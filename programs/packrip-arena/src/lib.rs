//! PackRip Arena — provably fair game-asset pack rips on Solana.
//!
//! Flow:
//!   1. `initialize_session` (base layer): create the player's session PDA
//!      holding pack balance + collection summary.
//!   2. `delegate_session` (base layer): delegate the session PDA to a
//!      MagicBlock Ephemeral Rollup (ER) so rips run real-time, zero-fee.
//!   3. `request_rip` (inside ER): CPI into the MagicBlock VRF program via
//!      the ephemeral oracle queue, naming `callback_rip` as the callback.
//!      The outcome is fixed by the VRF seed at this point — neither the
//!      player nor the house can re-roll or swap it.
//!   4. `callback_rip` (inside ER): only callable by the VRF program's
//!      scoped identity signer, after the VRF proof is verified on-chain.
//!      Consumes the 32-byte randomness, derives 5 cards with the published
//!      rarity table, and writes them into the session account.
//!   5. `commit_session` / `undelegate_session` (inside ER): commit the
//!      updated collection back to the Solana base layer (and optionally
//!      return account ownership to this program).
//!
//! STATUS: built with Anchor 0.32 + ephemeral-rollups-sdk 0.18
//! (anchor-compat) + ephemeral-vrf-sdk 0.18 (anchor-compat). See README
//! for the verified build/deploy status and program id.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};
use ephemeral_vrf_sdk::anchor::vrf;
use ephemeral_vrf_sdk::instructions::{create_request_randomness_ix, RequestRandomnessParams};
use ephemeral_vrf_sdk::types::SerializableAccountMeta;

// Program id (devnet). Anchor.toml [programs.devnet] must match.
declare_id!("5d8Bw8kcyeox8xpfz8jmZQQdwXv9EDC3B5J48i8mgXFy");

pub const CARDS_PER_PACK: usize = 5;
/// Rarity weights per 10,000 rolls — published odds, exact integers.
/// [Common 60%, Rare 25%, Epic 10%, Legendary 4%, Mythic 1%]
pub const RARITY_WEIGHTS: [u32; 5] = [6000, 2500, 1000, 400, 100];
pub const TOTAL_WEIGHT: u32 = 10_000;

#[ephemeral]
#[program]
pub mod packrip_arena {
    use super::*;

    /// Create the player's session account on the base layer.
    pub fn initialize_session(ctx: Context<InitializeSession>, packs: u32) -> Result<()> {
        let session = &mut ctx.accounts.session;
        session.player = ctx.accounts.player.key();
        session.packs_remaining = packs;
        session.packs_ripped = 0;
        session.pending_rip = false;
        session.last_cards = [Card::default(); CARDS_PER_PACK];
        session.rarity_counts = [0; 5];
        session.bump = ctx.bumps.session;
        Ok(())
    }

    /// Delegate the session PDA to the Ephemeral Rollup. The `#[delegate]`
    /// macro on the accounts struct injects the delegation accounts and
    /// this `delegate_session` CPI helper; `del` marks the account.
    pub fn delegate_session(ctx: Context<DelegateSession>) -> Result<()> {
        ctx.accounts.delegate_session(
            &ctx.accounts.player,
            &[b"session", ctx.accounts.player.key.as_ref()],
            DelegateConfig::default(),
        )?;
        Ok(())
    }

    /// Inside the ER: spend one pack and request VRF randomness.
    /// `client_seed` mixes player input into the VRF seed so requests are
    /// unique even for identical session state.
    pub fn request_rip(ctx: Context<RequestRip>, client_seed: u8) -> Result<()> {
        let session = &mut ctx.accounts.session;
        require!(session.packs_remaining > 0, PackRipError::NoPacksLeft);
        require!(!session.pending_rip, PackRipError::RipAlreadyPending);
        session.packs_remaining -= 1;
        session.pending_rip = true;

        let ix = create_request_randomness_ix(RequestRandomnessParams {
            payer: ctx.accounts.player.key(),
            // Inside the ER this must be DEFAULT_EPHEMERAL_QUEUE
            // (5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc); on the base
            // layer it would be DEFAULT_QUEUE
            // (Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh). The address
            // constraint on `oracle_queue` below pins the ER queue.
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: ID,
            callback_discriminator: instruction::CallbackRip::DISCRIMINATOR.to_vec(),
            caller_seed: [client_seed; 32],
            accounts_metas: Some(vec![SerializableAccountMeta {
                pubkey: session.key(),
                is_signer: false,
                is_writable: true,
            }]),
            ..Default::default()
        });
        ctx.accounts
            .invoke_signed_vrf(&ctx.accounts.player.to_account_info(), &ix)?;
        Ok(())
    }

    /// VRF callback. The `vrf_program_identity` signer can only be produced
    /// by the VRF program after proof verification, so a direct call by any
    /// user reverts before reaching this handler.
    pub fn callback_rip(ctx: Context<CallbackRip>, randomness: [u8; 32]) -> Result<()> {
        let session = &mut ctx.accounts.session;
        require!(session.pending_rip, PackRipError::NoPendingRip);

        for i in 0..CARDS_PER_PACK {
            // Each card consumes 4 fresh bytes of the VRF output.
            let roll = u32::from_le_bytes(
                randomness[i * 4..i * 4 + 4].try_into().unwrap(),
            ) % TOTAL_WEIGHT;
            let rarity = roll_to_rarity(roll);
            let power = power_for(rarity, randomness[20 + i]);
            session.last_cards[i] = Card { rarity, power, roll };
            session.rarity_counts[rarity as usize] += 1;
        }
        session.packs_ripped += 1;
        session.pending_rip = false;
        Ok(())
    }

    /// Commit session state from the ER back to the base layer without
    /// undelegating (player keeps ripping in the same session).
    pub fn commit_session(ctx: Context<CommitSession>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.player.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit(&[ctx.accounts.session.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }

    /// Commit + undelegate: final state lands on Solana, account ownership
    /// returns to this program.
    pub fn undelegate_session(ctx: Context<CommitSession>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.player.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.session.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }
}

/// Map a roll in [0, TOTAL_WEIGHT) to a rarity index 0..=4.
/// Mirrors `rollToRarity` in demo/packrip-core.js exactly.
fn roll_to_rarity(roll: u32) -> u8 {
    let mut acc = 0u32;
    for (i, w) in RARITY_WEIGHTS.iter().enumerate() {
        acc += w;
        if roll < acc {
            return i as u8;
        }
    }
    4 // unreachable: weights sum to TOTAL_WEIGHT
}

/// Power within the rarity's published range, from one VRF byte.
/// Ranges mirror demo/packrip-core.js: C 10-40, R 41-70, E 71-90,
/// L 91-99, M 100-120.
fn power_for(rarity: u8, byte: u8) -> u8 {
    let (lo, hi): (u8, u8) = match rarity {
        0 => (10, 40),
        1 => (41, 70),
        2 => (71, 90),
        3 => (91, 99),
        _ => (100, 120),
    };
    lo + (byte % (hi - lo + 1))
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default)]
pub struct Card {
    pub rarity: u8, // 0 Common .. 4 Mythic
    pub power: u8,
    pub roll: u32, // raw roll, kept for auditability
}

#[account]
pub struct Session {
    pub player: Pubkey,
    pub packs_remaining: u32,
    pub packs_ripped: u32,
    pub pending_rip: bool,
    pub last_cards: [Card; CARDS_PER_PACK],
    pub rarity_counts: [u32; 5],
    pub bump: u8,
}

impl Session {
    // 8 discriminator + 32 + 4 + 4 + 1 + 5*(1+1+4) + 5*4 + 1
    pub const SPACE: usize = 8 + 32 + 4 + 4 + 1 + CARDS_PER_PACK * 6 + 20 + 1;
}

#[derive(Accounts)]
pub struct InitializeSession<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(
        init,
        payer = player,
        space = Session::SPACE,
        seeds = [b"session", player.key().as_ref()],
        bump
    )]
    pub session: Account<'info, Session>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateSession<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    /// CHECK: session PDA being delegated; ownership moves to the
    /// delegation program, state is cloned into the ER. Untyped because
    /// delegation changes ownership (typed accounts are rejected by the
    /// `#[delegate]` macro).
    #[account(mut, del, seeds = [b"session", player.key().as_ref()], bump)]
    pub session: UncheckedAccount<'info>,
    // buffer_session / delegation_record_session /
    // delegation_metadata_session / owner_program / delegation_program /
    // system_program are injected by #[delegate].
}

#[vrf]
#[derive(Accounts)]
pub struct RequestRip<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [b"session", player.key().as_ref()],
        bump = session.bump,
        has_one = player
    )]
    pub session: Account<'info, Session>,
    /// CHECK: MagicBlock VRF oracle queue inside the ER
    /// (DEFAULT_EPHEMERAL_QUEUE). Address-pinned so a caller cannot point
    /// the request at a queue they control.
    #[account(mut, address = ephemeral_vrf_sdk::consts::DEFAULT_EPHEMERAL_QUEUE)]
    pub oracle_queue: AccountInfo<'info>,
}

#[derive(Accounts)]
pub struct CallbackRip<'info> {
    /// Only the VRF program can sign for this scoped identity PDA, and it
    /// only does so after verifying the VRF proof on-chain.
    #[account(address = ephemeral_vrf_sdk::consts::scoped_vrf_identity(&crate::ID))]
    pub vrf_program_identity: Signer<'info>,
    #[account(mut)]
    pub session: Account<'info, Session>,
}

#[commit]
#[derive(Accounts)]
pub struct CommitSession<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [b"session", player.key().as_ref()],
        bump = session.bump,
        has_one = player
    )]
    pub session: Account<'info, Session>,
    // magic_context / magic_program accounts are injected by #[commit].
}

#[error_code]
pub enum PackRipError {
    #[msg("No packs left in this session")]
    NoPacksLeft,
    #[msg("A rip is already waiting for its VRF callback")]
    RipAlreadyPending,
    #[msg("Callback arrived with no pending rip")]
    NoPendingRip,
}
