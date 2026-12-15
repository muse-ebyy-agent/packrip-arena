// PackRip Arena — core rarity logic.
// Shared by the browser demo (window.PackRipCore) and the Node test suite
// (module.exports). No dependencies.
//
// On-chain, the 32-byte seed comes from MagicBlock VRF: the program requests
// randomness, the VRF oracle fulfills it with a proof verified on-chain, and
// the callback consumes the output exactly like deriveCards() does here.
// In this local demo the seed is generated in the browser and a hash
// commitment is shown before the reveal, mirroring the request -> callback
// flow. The demo hash (cyrb53) is NOT cryptographic; the real fairness
// guarantee is the VRF proof, not this hash.

(function (global) {
  "use strict";

  // Rarity table. `weight` is per 10,000 rolls (basis points), so the odds
  // shown to players are exact integers with no float rounding.
  var RARITIES = [
    { id: "common",    label: "Common",    weight: 6000, color: "#9aa7b4", power: [10, 40] },
    { id: "rare",      label: "Rare",      weight: 2500, color: "#3fa9f5", power: [41, 70] },
    { id: "epic",      label: "Epic",      weight: 1000, color: "#b45cf0", power: [71, 90] },
    { id: "legendary", label: "Legendary", weight: 400,  color: "#f5a623", power: [91, 99] },
    { id: "mythic",    label: "Mythic",    weight: 100,  color: "#f5455c", power: [100, 120] },
  ];
  var TOTAL_WEIGHT = RARITIES.reduce(function (s, r) { return s + r.weight; }, 0); // 10000
  var CARDS_PER_PACK = 5;

  var ASSET_POOL = {
    common:    ["Rusty Blade", "Canvas Boots", "Wooden Shield", "Copper Charm", "Trail Rations"],
    rare:      ["Storm Dagger", "Ember Bow", "Tide Amulet", "Scout Cloak", "Iron Golem Core"],
    epic:      ["Void Reaper", "Phoenix Feather", "Gravity Boots", "Soul Lantern", "Dragon Scale Mail"],
    legendary: ["Excalibur Fragment", "World Tree Seed", "Chrono Watch", "Leviathan Heart"],
    mythic:    ["Genesis Crown", "Starforge Hammer", "The First Key"],
  };

  // cyrb53 — small deterministic string hash, demo-only (see header note).
  function hash53(str, seed) {
    var h1 = 0xdeadbeef ^ (seed | 0), h2 = 0x41c6ce57 ^ (seed | 0);
    for (var i = 0, ch; i < str.length; i++) {
      ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }

  function hashHex(str) {
    var a = hash53(str, 0).toString(16).padStart(14, "0");
    var b = hash53(str, 0x9e3779b9).toString(16).padStart(14, "0");
    return (a + b).slice(0, 32);
  }

  // Commitment shown to the player BEFORE the reveal (demo mirror of the
  // on-chain VRF request: the outcome is fixed before anyone sees it).
  function commitmentFor(seedHex) {
    return hashHex("packrip-commit:" + seedHex);
  }

  function verifyCommitment(seedHex, commitment) {
    return commitmentFor(seedHex) === commitment;
  }

  // roll: integer in [0, TOTAL_WEIGHT)
  function rollToRarity(roll) {
    if (!Number.isInteger(roll) || roll < 0 || roll >= TOTAL_WEIGHT) {
      throw new RangeError("roll out of range: " + roll);
    }
    var acc = 0;
    for (var i = 0; i < RARITIES.length; i++) {
      acc += RARITIES[i].weight;
      if (roll < acc) return RARITIES[i];
    }
    return RARITIES[RARITIES.length - 1]; // unreachable
  }

  // Deterministically derive a pack from a seed. Same seed -> same pack,
  // which is what makes the reveal auditable after the fact.
  function deriveCards(seedHex, count) {
    count = count || CARDS_PER_PACK;
    var cards = [];
    for (var i = 0; i < count; i++) {
      var roll = hash53(seedHex + ":roll:" + i, 7) % TOTAL_WEIGHT;
      var rarity = rollToRarity(roll);
      var pool = ASSET_POOL[rarity.id];
      var name = pool[hash53(seedHex + ":name:" + i, 13) % pool.length];
      var span = rarity.power[1] - rarity.power[0] + 1;
      var power = rarity.power[0] + (hash53(seedHex + ":power:" + i, 29) % span);
      cards.push({ index: i, roll: roll, rarity: rarity.id, label: rarity.label,
                   color: rarity.color, name: name, power: power });
    }
    return cards;
  }

  function randomSeedHex() {
    var bytes = new Uint8Array(16);
    if (global.crypto && global.crypto.getRandomValues) {
      global.crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
  }

  var api = {
    RARITIES: RARITIES, TOTAL_WEIGHT: TOTAL_WEIGHT, CARDS_PER_PACK: CARDS_PER_PACK,
    ASSET_POOL: ASSET_POOL, hashHex: hashHex, commitmentFor: commitmentFor,
    verifyCommitment: verifyCommitment, rollToRarity: rollToRarity,
    deriveCards: deriveCards, randomSeedHex: randomSeedHex,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.PackRipCore = api;
})(typeof window !== "undefined" ? window : globalThis);
