/**
 * PackRip Arena — TypeScript client sketch (devnet).
 *
 * STATUS: compiled IDL is wired in (idl/packrip_arena.json, program
 * CuZWWYFVAPnyFLvCXL45wnin4gLAS7J2W83opxaLpXNw, deployed on devnet
 * 16 Dec 2026). Running it end-to-end still needs a funded devnet
 * keypair for fees; that run has not been executed yet.
 * It documents the exact call sequence
 * the demo simulates:
 *   initialize (base) -> delegate (base) -> request_rip (ER)
 *   -> wait for callback_rip to land (ER) -> commit/undelegate (ER)
 *
 * Endpoints: base layer devnet https://api.devnet.solana.com,
 * Ephemeral Rollup https://devnet.magicblock.app.
 */
import { AnchorProvider, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import IDL from "../idl/packrip_arena.json";

const BASE_RPC = "https://api.devnet.solana.com";
const ER_RPC = "https://devnet.magicblock.app";
// DEFAULT_EPHEMERAL_QUEUE — VRF oracle queue inside the rollup.
const EPHEMERAL_QUEUE = new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");

export async function ripOnePack(programId: PublicKey, payer: Keypair) {
  const wallet = new Wallet(payer);
  const base = new AnchorProvider(new Connection(BASE_RPC, "confirmed"), wallet, {});
  const er = new AnchorProvider(new Connection(ER_RPC, "confirmed"), wallet, {});
  const programBase = new Program(IDL as any, base);
  const programEr = new Program(IDL as any, er);

  const [session] = PublicKey.findProgramAddressSync(
    [Buffer.from("session"), payer.publicKey.toBuffer()],
    programId,
  );

  // 1. Base layer: create session (skip if it already exists), then delegate.
  //    Anchor resolves the delegation PDAs (buffer/record/metadata) and the
  //    delegation/system programs from the IDL.
  await programBase.methods.initializeSession(10)
    .accounts({ player: payer.publicKey, session }).rpc();
  await programBase.methods.delegateSession()
    .accounts({ player: payer.publicKey, session }).rpc();

  // 2. Inside the ER: request the rip. The VRF callback lands in a later
  //    slot as its own transaction — poll the session account until
  //    `pendingRip` flips back to false and `lastCards` is populated.
  await programEr.methods.requestRip(Math.floor(Math.random() * 256))
    .accounts({ player: payer.publicKey, session, oracleQueue: EPHEMERAL_QUEUE })
    .rpc();
  let state: any;
  do {
    await new Promise((r) => setTimeout(r, 400));
    state = await (programEr.account as any).session.fetch(session);
  } while (state.pendingRip);
  console.log("cards:", state.lastCards);

  // 3. Commit the collection back to Solana (or undelegate to end session).
  await programEr.methods.commitSession()
    .accounts({ player: payer.publicKey, session }).rpc();

  return session;
}
