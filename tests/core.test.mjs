// Node test suite for the demo core logic. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../demo/packrip-core.js");

test("rarity weights sum to exactly 10000 (published odds are exact)", () => {
  assert.equal(Core.TOTAL_WEIGHT, 10000);
  assert.equal(Core.RARITIES.reduce((s, r) => s + r.weight, 0), 10000);
});

test("rollToRarity respects tier boundaries", () => {
  assert.equal(Core.rollToRarity(0).id, "common");
  assert.equal(Core.rollToRarity(5999).id, "common");
  assert.equal(Core.rollToRarity(6000).id, "rare");
  assert.equal(Core.rollToRarity(8499).id, "rare");
  assert.equal(Core.rollToRarity(8500).id, "epic");
  assert.equal(Core.rollToRarity(9499).id, "epic");
  assert.equal(Core.rollToRarity(9500).id, "legendary");
  assert.equal(Core.rollToRarity(9899).id, "legendary");
  assert.equal(Core.rollToRarity(9900).id, "mythic");
  assert.equal(Core.rollToRarity(9999).id, "mythic");
  assert.throws(() => Core.rollToRarity(10000), RangeError);
  assert.throws(() => Core.rollToRarity(-1), RangeError);
});

test("deriveCards is deterministic: same seed, same pack (auditable reveal)", () => {
  const a = Core.deriveCards("0123456789abcdef0123456789abcdef");
  const b = Core.deriveCards("0123456789abcdef0123456789abcdef");
  assert.deepEqual(a, b);
  assert.equal(a.length, Core.CARDS_PER_PACK);
  const c = Core.deriveCards("fedcba9876543210fedcba9876543210");
  assert.notDeepEqual(a, c);
});

test("every derived card is consistent with its roll and power range", () => {
  for (let i = 0; i < 200; i++) {
    const seed = Core.hashHex("seed-" + i).padEnd(32, "0");
    for (const card of Core.deriveCards(seed)) {
      assert.equal(Core.rollToRarity(card.roll).id, card.rarity);
      const tier = Core.RARITIES.find((r) => r.id === card.rarity);
      assert.ok(card.power >= tier.power[0] && card.power <= tier.power[1]);
      assert.ok(Core.ASSET_POOL[card.rarity].includes(card.name));
    }
  }
});

test("commitment verifies for the true seed and fails for any other", () => {
  const seed = Core.randomSeedHex();
  const commitment = Core.commitmentFor(seed);
  assert.equal(Core.verifyCommitment(seed, commitment), true);
  assert.equal(Core.verifyCommitment(Core.randomSeedHex(), commitment), false);
});

test("empirical rarity distribution tracks published odds (20k packs)", () => {
  const counts = Object.fromEntries(Core.RARITIES.map((r) => [r.id, 0]));
  const packs = 20000;
  for (let i = 0; i < packs; i++) {
    const seed = Core.hashHex("dist-" + i).padEnd(32, "0");
    for (const card of Core.deriveCards(seed)) counts[card.rarity]++;
  }
  const total = packs * Core.CARDS_PER_PACK;
  for (const r of Core.RARITIES) {
    const expected = r.weight / 10000;
    const actual = counts[r.id] / total;
    assert.ok(Math.abs(actual - expected) < 0.01,
      `${r.id}: expected ~${expected}, got ${actual.toFixed(4)}`);
  }
});
