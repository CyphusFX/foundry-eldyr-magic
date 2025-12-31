export const MODULE_ID = "eldyr-magic";

export function registerSettings() {
  game.settings.register(MODULE_ID, "arcanaList", {
    name: "Arcana List",
    hint: "JSON list of Arcana concepts.",
    scope: "world",
    config: false,
    type: Object,
    default: {
      acid: "Acid",
      cold: "Cold",
	  earth: "Earth",
      fire: "Fire",
      force: "Force",
      lightning: "Lightning",
      necrotic: "Necrotic",
      poison: "Poison",
      psychic: "Psychic",
      radiant: "Radiant",
      thunder: "Thunder",
      spatial: "Spatial/Translocation",
      conjuration: "Conjuration/Summoning",
      life: "Life/Healing",
      mana: "Mana Control",
      weapon: "Weapon Arts",
      illusion: "Illusion",
      evocation: "Evocation",
      abjuration: "Protection/Abjuration",
      divination: "Divination",
      enchantment: "Enchantment",
      transmutation: "Augmentation/Transmutation",
	  blood: "Blood",
      necromancy: "Dark/Necromancy",
      dunamancy: "Dunamancy",
      cryptomancy: "Cryptomancy/Metamagic"
    }
  });

  game.settings.register(MODULE_ID, "casterMode", {
    name: "Knowledge Point Formula",
    hint: "Full = 1 + mod; Other = 1 + ceil(mod/2).",
    scope: "world",
    config: true,
    type: String,
    choices: {
      standard: "Full vs Other (per class progression)",
      allFull: "Treat everyone as Full",
      allOther: "Treat everyone as Other"
    },
    default: "standard"
  });

  game.settings.register(MODULE_ID, "warlockCountsAs", {
    name: "Warlock Counts As",
    hint: "Warlock is special in Eldyr text; choose how KP formula treats it.",
    scope: "world",
    config: true,
    type: String,
    choices: { full: "Full", other: "Other" },
    default: "other"
  });

  // Optional: “fixed per-level” vs “recalc per level” (your doc implies fixed)
  game.settings.register(MODULE_ID, "perLevelMode", {
    name: "Per-Level Award Mode",
    hint: "Doc says each level gains same as first level; this uses fixed per-level once enabled.",
    scope: "world",
    config: true,
    type: String,
    choices: {
      fixed: "Fixed (store kpPerLevel once)",
      recalc: "Recalculate each level from current mod (house rule)"
    },
    default: "fixed"
  });
}
