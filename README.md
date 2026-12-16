# PackRip Arena

**Provably fair pack rips for game assets, built on Solana with MagicBlock
VRF + Ephemeral Rollups.** Solana Blitz v11 — Play the Market (Entertainment Finance): users own, trade and win real value.

## The problem

Pack-opening is one of the biggest money loops in games, and on-chain
versions inherit the worst of both worlds:

- **Players can't trust the odds.** If rarity is rolled by a server (or by a
  hash the house can grind), the published drop rates are just marketing.
  "Provably fair" schemes based on commit-reveal still let the house choose
  when to reveal.
- **Base-layer latency and fees kill the loop.** A rip is a burst of small
  state changes (spend pack → roll → reveal → update collection). Doing that
  as separate Solana transactions is slow, and charging a fee per rip makes
  small packs uneconomical.

## How PackRip Arena works

1. **Own packs on Solana.** A session PDA holds your pack balance and
   collection summary on the base layer.
2. **Delegate the session to an Ephemeral Rollup.** One delegation
   transaction clones the session account into a MagicBlock ER, where rips
   execute in real time with zero fees.
3. **Request randomness from MagicBlock VRF.** `request_rip` CPIs into the
   VRF program through the ephemeral oracle queue
   (`DEFAULT_EPHEMERAL_QUEUE`). The outcome is fixed by the VRF seed at
   request time — it cannot be re-rolled by the player or swapped by the
   house.
4. **The VRF callback reveals the cards.** The oracle fulfills the request
   with a proof that is verified on-chain; only then does the VRF program
   sign for its scoped identity PDA and call `callback_rip`, which derives
   5 cards from the 32-byte output using the published rarity table.
5. **Commit back to Solana.** `commit_session` syncs the updated collection
   to the base layer (or `undelegate_session` ends the session and returns
   account ownership). Final state always settles on Solana.

Published odds are exact integers per 10,000 rolls — no float rounding:

| Rarity    | Odds   | Power range |
|-----------|--------|-------------|
| Common    | 60.00% | 10–40       |
| Rare      | 25.00% | 41–70       |
| Epic      | 10.00% | 71–90       |
| Legendary | 4.00%  | 91–99       |
| Mythic    | 1.00%  | 100–120     |

Every card stores its raw roll on-chain, so any reveal can be audited
against the VRF output after the fact.

## Architecture

```
Solana base layer (devnet)                MagicBlock Ephemeral Rollup
┌────────────────────────────┐  delegate  ┌──────────────────────────────┐
│ Session PDA                │ ─────────► │ Session account (ER clone)   │
│  packs, collection summary │            │  request_rip ──► VRF queue   │
│                            │ ◄───────── │  callback_rip ◄── VRF oracle │
└────────────────────────────┘   commit   │  (proof verified on-chain)   │
                                          └──────────────────────────────┘
```

- `programs/packrip-arena/src/lib.rs` — Anchor program: `initialize_session`,
  `delegate_session` (`#[delegate]`), `request_rip` (`#[vrf]` CPI),
  `callback_rip` (scoped VRF identity signer), `commit_session` /
  `undelegate_session` (`#[commit]`).
- `client/packrip-client.ts` — TypeScript call sequence against devnet base
  layer + `https://devnet.magicblock.app`.
- `demo/` — zero-dependency static demo that simulates the full
  delegate → VRF request → callback → commit flow in the browser, including
  a commitment shown before the reveal and a verify button that re-derives
  the pack deterministically.
- `tests/core.test.mjs` — Node tests for the rarity logic shared by the
  demo (the same table the program implements): boundary rolls,
  determinism, commitment verification, and a 20,000-pack distribution check
  against the published odds.

## Run the demo

No build step, no dependencies:

```bash
npm run demo        # python3 -m http.server 4173 --directory demo
# open http://localhost:4173
```

Or just open `demo/index.html` in a browser. Press **Rip a pack** and watch
the session state walk through delegate → VRF request (commitment shown
before reveal) → callback reveal → commit. **Verify** re-derives the pack
from the revealed seed and checks it against the pre-reveal commitment.

Run the logic tests:

```bash
npm test            # node --test "tests/*.test.mjs"
```

## Build & deploy the program (devnet)

Verified 15 Dec 2026 on the build machine:

- Toolchain: Rust 1.85.0, Solana CLI 3.1.9 (platform-tools v1.52),
  Anchor CLI 0.32.1.
- `anchor build` **succeeds** — `packrip_arena.so` (399 KB) + IDL
  (`idl/packrip_arena.json`, copied from `target/idl/`).
- Program id: `CuZWWYFVAPnyFLvCXL45wnin4gLAS7J2W83opxaLpXNw`
  (matches `declare_id!` and `Anchor.toml` `[programs.devnet]`).
- Pins that actually compile: `anchor-lang` 0.32,
  `ephemeral-rollups-sdk` 0.18 `anchor-compat`,
  `ephemeral-vrf-sdk` 0.18 `anchor-compat` (the 0.2 line is yanked on
  crates.io, and the plain `anchor` feature targets Anchor 1.x).
  `#[delegate]` / `#[commit]` go on the accounts struct, not the
  handler; commit goes through `MagicIntentBundleBuilder`.
- Demo logic tests: `npm test` → 6/6 pass.

**Deployed to devnet 16 Dec 2026** via the 0tx.io draft lease pool
(rent fronted from a recycled devnet pool; lease extended to
30 Dec 2026). The binary is rebuilt for sBPF v3
(`cargo build-sbf --tools-version v1.54 --arch v3`, 371,056 bytes):

- Program: https://explorer.solana.com/address/CuZWWYFVAPnyFLvCXL45wnin4gLAS7J2W83opxaLpXNw?cluster=devnet
- Deploy tx: https://explorer.solana.com/tx/4r3as6RRLn1XMkNDYniDzwKMTi32bE9fzK1n71N7qmKczHSV3fFVpNsztMCawQLvCis8nzGwchVDSsDJ2TQoLFDf?cluster=devnet

Honest status: the program is live on devnet, but an end-to-end
initialize → delegate → request_rip → callback → commit run has not
been executed yet (the tester wallet still needs devnet SOL for fees);
the demo simulates the same flow the deployed program implements.

## Why MagicBlock

- **VRF** gives randomness with an on-chain-verified proof and a callback
  only the VRF program can sign — exactly the trust property pack odds need,
  with no commit-reveal timing games.
- **Ephemeral Rollups** make the rip loop feel like a game (real-time,
  zero-fee) while keeping ownership and final settlement on Solana, where
  the assets can trade.

## Roadmap

- Pack sales + marketplace for pulled assets (the Entertainment Finance loop:
  rip → trade → re-rip).
- Season ladders: arena battles using card power, settled in the ER.
- Private ER sessions for high-value packs (hidden pulls until reveal).
