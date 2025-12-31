import { MODULE_ID, registerSettings } from "./settings.js";

/**
 * Eldyr Magic (Arcana + Knowledge Points)
 * Quick-value MVP:
 *  - Adds an "Arcana" tab to every dnd5e Character sheet
 *  - Stores Arcana + Knowledge Points on actor flags
 *  - Enable/disable per actor from the tab
 *  - Auto-awards Knowledge Points when character level increases
 */

Hooks.once("init", async () => {
  registerSettings();
  // Preload handlebars templates used by the sheet tab.
  await loadTemplates([
    "modules/eldyr-magic/templates/arcana-tab.hbs",
    "modules/eldyr-magic/templates/arcana-config.hbs"
  ]);
});

Hooks.once("ready", () => {
  // A tiny API you can use from macros/console for quick testing.
  game.eldyrMagic = {
    MODULE_ID,
    enableForActor,
    disableForActor,
    recalcForActor,
    resolveCasterType,
    computeKpPerLevel
  };
});

/**
 * Auto-award Knowledge Points when character level increases.
 */
Hooks.on("preUpdateActor", (actor, change) => {
  try {
    if (actor.type !== "character") return;
    if (!actor.getFlag(MODULE_ID, "enabled")) return;

    const oldLevel = Number(actor.system?.details?.level ?? 0);
    const newLevel = Number(foundry.utils.getProperty(change, "system.details.level") ?? oldLevel);
    if (!Number.isFinite(newLevel) || newLevel <= oldLevel) return;

    const delta = newLevel - oldLevel;

    const perLevelMode = game.settings.get(MODULE_ID, "perLevelMode");
    let kpPerLevel = actor.getFlag(MODULE_ID, "kpPerLevel");

    if (perLevelMode === "recalc" || kpPerLevel == null) {
      const { ability, mod } = getSpellcastingAbilityAndMod(actor);
      const casterType = resolveCasterType(actor);
      kpPerLevel = computeKpPerLevel(mod, casterType);

      // In fixed mode, lock it in on first award.
      if (perLevelMode === "fixed" && kpPerLevel != null) {
        foundry.utils.setProperty(change, `flags.${MODULE_ID}.kpPerLevel`, kpPerLevel);
        foundry.utils.setProperty(change, `flags.${MODULE_ID}.spellcastingAbility`, ability ?? null);
        foundry.utils.setProperty(change, `flags.${MODULE_ID}.casterType`, casterType);
      }
    }

    if (!Number.isFinite(kpPerLevel)) return;

    const earned = Number(actor.getFlag(MODULE_ID, "kpEarned") ?? 0);
    foundry.utils.setProperty(change, `flags.${MODULE_ID}.kpEarned`, earned + delta * kpPerLevel);
  } catch (e) {
    console.error(`${MODULE_ID} | preUpdateActor failed`, e);
  }
});

/**
 * Sheet tab injection.
 */
// The dnd5e system has moved to ApplicationV2-based sheets in Foundry v13.
// Those fire renderActorSheetV2 (and renderApplicationV2). We hook both, plus the legacy hook.
Hooks.on("renderActorSheet", injectArcanaTab);
Hooks.on("renderActorSheetV2", injectArcanaTab);
Hooks.on("renderApplicationV2", injectArcanaTab);

async function injectArcanaTab(app, html) {
  try {
    // In V2 hooks, html may be an HTMLElement rather than a jQuery object.
    const $html = html?.find ? html : (html ? globalThis.$(html) : null);
    if (!$html?.length) return;

    // Identify an actor-sheet-like app (avoid injecting into item sheets).
    // In many sheets, app.document is the underlying Document.
    const doc = app?.document ?? app?.object;
    let actor = null;

    // Primary: Actor sheets expose an Actor as the document/object.
    if (doc?.documentName === "Actor") actor = doc;

    // Fallback: legacy ActorSheet apps expose app.actor, but item sheets also do—so only accept
    // it when the application looks like an Actor sheet.
    const appName = String(app?.constructor?.name ?? "").toLowerCase();
    if (!actor && appName.includes("actorsheet") && app?.actor?.documentName === "Actor") {
      actor = app.actor;
    }

    // If we still don't have an Actor document, bail (prevents tabs appearing on item sheets).
    if (!actor || actor.type !== "character") return;

    if (game.system?.id !== "dnd5e") return;

    // Find a tab nav + determine group.
    const $tabsNav = $html
      .find("nav.tabs[data-group], nav.tabs, .tabs[data-group], .sheet-tabs, nav.sheet-tabs")
      .first();
    if (!$tabsNav.length) return;

    const group = $tabsNav.attr("data-group") || "primary";

    // Find the container which holds tab panels for this group.
    // Prefer: parent of first tab in this group.
    const $existingTab = $html.find(`.tab[data-group='${group}']`).first();
    const $tabContainer = $existingTab.length
      ? $existingTab.parent()
      : ($html.find(".sheet-body").first().length ? $html.find(".sheet-body").first() : $html);

    // Add tab button if missing.
    if (!$tabsNav.find(`[data-tab='eldyr-magic']`).length) {
      $tabsNav.append(
        `<a class="item eldyr-magic-tab" data-group="${group}" data-tab="eldyr-magic" title="Arcana"><i class="fas fa-hat-wizard"></i><span class="eldyr-magic-tab__label">Arcana</span></a>`
      );
    } else {
      // Ensure our tab has the right group (some sheets require it)
      $tabsNav.find(`[data-tab='eldyr-magic']`).attr("data-group", group);
    }

    // Make sure our tab carries a predictable class, and hide the label on mini/side tab bars.
    const $ourTab = $tabsNav.find(`[data-tab='eldyr-magic']`);
    $ourTab.addClass("eldyr-magic-tab");
    const navEl = $tabsNav.get(0);
    const navClass = String(navEl?.className ?? "").toLowerCase();
    const parentClass = String($tabsNav.closest("[class]").map((i, e) => e.className).get().join(" ")).toLowerCase();
    const isVertical = String($tabsNav.attr("aria-orientation") ?? "").toLowerCase() === "vertical";
    const isMiniNav =
      isVertical ||
      navClass.includes("mini") ||
      navClass.includes("side") ||
      navClass.includes("vertical") ||
      parentClass.includes("mini") ||
      parentClass.includes("sidebar") ||
      parentClass.includes("side");
    if (isMiniNav) $ourTab.addClass("eldyr-magic--icononly");


    // Render panel content.
    const arcanaList = game.settings.get(MODULE_ID, "arcanaList") || {};
    const viewModel = buildArcanaViewModel(actor, arcanaList);
    const contentHtml = await renderTemplate("modules/eldyr-magic/templates/arcana-tab.hbs", viewModel);

    // Add panel if missing, otherwise update.
    const panelSelector = `.tab[data-tab='eldyr-magic'][data-group='${group}'], .tab[data-tab='eldyr-magic']:not([data-group])`;
    const $panel = $tabContainer.find(panelSelector).first();
    if (!$panel.length) {
      $tabContainer.append(
        `<section class="tab" data-group="${group}" data-tab="eldyr-magic">${contentHtml}</section>`
      );
    } else {
      $panel.html(contentHtml).attr("data-group", group);
    }

    // Wire our UI controls.
    $html
      .find("[data-eldyr-action]")
      .off("click.eldyrMagic")
      .on("click.eldyrMagic", async (ev) => {
        ev.preventDefault();
        const action = ev.currentTarget.dataset.eldyrAction;
        const key = ev.currentTarget.dataset.eldyrKey;
        await handleArcanaAction(actor, action, key);
        // Re-rendering the full sheet can reset the active tab back to the first tab.
        // Preserve that the user was interacting with our Arcana tab.
        app._eldyrRestoreTab = "eldyr-magic";
        app.render(true);
      });

    $html
      .find("[data-eldyr-toggle]")
      .off("change.eldyrMagic")
      .on("change.eldyrMagic", async (ev) => {
        const action = ev.currentTarget.dataset.eldyrToggle;
        const key = ev.currentTarget.dataset.eldyrKey;
        const value = ev.currentTarget.value;
        await handleArcanaAction(actor, action, key, value);
        app._eldyrRestoreTab = "eldyr-magic";
        app.render(true);
      });

    // Set the caster override select to the current value (avoid relying on template helpers).
    $html.find("select[data-eldyr-toggle='setCasterTypeOverride']").each((_, el) => {
      const cur = el.dataset.eldyrCurrent || "auto";
      el.value = cur;

      // Per your requested workflow: caster type is selectable *before* enabling Eldyr Arcana,
      // and locked afterwards. We also force-enable/disable the control explicitly because
      // some dnd5e sheet modes can disable dynamically injected form fields.
      el.disabled = !!viewModel?.isEnabled;
      if (!viewModel?.isEnabled) el.removeAttribute("disabled");
    });

    // Ensure the Arcana tab actually switches even if the host sheet's Tabs controller
    // doesn't bind dynamically-added items.
    $tabsNav
      .off("click.eldyrMagicTab")
      .on("click.eldyrMagicTab", `[data-tab='eldyr-magic']`, (ev) => {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const $item = globalThis.$(ev.currentTarget);
        const g = $item.attr("data-group") || group;

        // Deactivate other nav items in this group
        $tabsNav.find(`.item[data-group='${g}']`).removeClass("active");
        $item.addClass("active");

        // Hide other panels + show ours
        $tabContainer.find(`.tab[data-group='${g}']`).removeClass("active");
        $tabContainer.find(`.tab[data-group='${g}'][data-tab='eldyr-magic']`).addClass("active");
      });

    // If we re-rendered due to an Arcana button click, restore the active tab.
    // We try the system's Tabs controller first; if unavailable, we toggle classes manually.
    if (app._eldyrRestoreTab) {
      const tabId = app._eldyrRestoreTab;
      delete app._eldyrRestoreTab;

      // Try Foundry's Tabs controllers (works on many sheets)
      try {
        const tabs = app._tabs;
        if (tabs) {
          // Tabs can be an array or an object keyed by group.
          if (Array.isArray(tabs)) {
            for (const t of tabs) t?.activate?.(tabId);
          } else {
            tabs[group]?.activate?.(tabId);
          }
        }
      } catch (_) {
        // ignore
      }

      // Manual fallback
      $tabsNav.find(`.item[data-group='${group}']`).removeClass("active");
      $tabsNav.find(`.item[data-group='${group}'][data-tab='${tabId}']`).addClass("active");
      $tabContainer.find(`.tab[data-group='${group}']`).removeClass("active");
      $tabContainer.find(`.tab[data-group='${group}'][data-tab='${tabId}']`).addClass("active");
    }
  } catch (e) {
    console.error(`${MODULE_ID} | injectArcanaTab failed`, e);
  }
}

// -----------------------------
// Core logic
// -----------------------------

function computeKpPerLevel(mod, casterType) {
  if (!Number.isFinite(mod)) mod = 0;
  // Eldyr: Full = 1 + mod; Other = 1 + ceil(mod/2)
  if (casterType === "full") return 1 + mod;
  return 1 + Math.ceil(mod / 2);
}

function resolveCasterType(actor) {
  const mode = game.settings.get(MODULE_ID, "casterMode");
  if (mode === "allFull") return "full";
  if (mode === "allOther") return "other";

  // Optional per-actor override (only if explicitly set)
  const override = actor.getFlag(MODULE_ID, "casterTypeOverride");
  if (override === "full" || override === "other") return override;

  const classes = actor.items.filter((i) => i.type === "class");

  // Collect any string-ish "progression" hints from each class spellcasting block.
  const hints = [];
  for (const c of classes) {
    const sc = c.system?.spellcasting;
    if (!sc) continue;

    const p = sc.progression;
    if (typeof p === "string") hints.push(p);

    for (const v of Object.values(sc)) {
      if (typeof v === "string") hints.push(v);
    }
  }

  const norm = hints.map((p) => String(p).toLowerCase());
  const has = (token) => norm.some((p) => p === token || p.includes(token));

  if (has("pact")) {
    return game.settings.get(MODULE_ID, "warlockCountsAs") || "other";
  }
  if (has("full")) return "full";
  if (has("half") || has("third")) return "other";

  // Fallback: conservative.
  if (classes.length && actor.system?.attributes?.spellcasting) return "other";
  return "other";
}

function getSpellcastingAbilityAndMod(actor) {
  // dnd5e stores spellcasting ability in system.attributes.spellcasting (e.g. "int")
  const ability = actor.system?.attributes?.spellcasting;
  const mod = ability ? Number(actor.system?.abilities?.[ability]?.mod ?? 0) : 0;
  return { ability, mod };
}

function initConceptMap(arcanaList) {
  return Object.fromEntries(Object.keys(arcanaList).map((k) => [k, 0]));
}

function buildArcanaViewModel(actor, arcanaList) {
  const enabled = !!actor.getFlag(MODULE_ID, "enabled");
  const concepts = actor.getFlag(MODULE_ID, "concepts") ?? {};
  const specialistUnlocked = actor.getFlag(MODULE_ID, "specialistUnlocked") ?? {};

  const earned = Number(actor.getFlag(MODULE_ID, "kpEarned") ?? 0);
  const spent = Number(actor.getFlag(MODULE_ID, "kpSpent") ?? 0);
  const remaining = Math.max(0, earned - spent);

  const { ability, mod } = getSpellcastingAbilityAndMod(actor);
  const casterType = resolveCasterType(actor);
  const kpPerLevel = actor.getFlag(MODULE_ID, "kpPerLevel") ?? computeKpPerLevel(mod, casterType);

  return {
    isEnabled: enabled,
    earned,
    spent,
    remaining,
    kpPerLevel: Number.isFinite(kpPerLevel) ? kpPerLevel : null,
    casterType,
    casterTypeOverride: actor.getFlag(MODULE_ID, "casterTypeOverride") ?? "auto",
    spellcastingAbility: ability || null,
    spellcastingMod: mod,
    rows: Object.entries(arcanaList).map(([key, label]) => ({
      key,
      label,
      level: Number(concepts[key] ?? 0),
      specialist: !!specialistUnlocked[key]
    }))
  };
}

async function handleArcanaAction(actor, action, key, value) {
  if (action === "enable") return enableForActor(actor);
  if (action === "disable") return disableForActor(actor);
  if (action === "recalc") return recalcForActor(actor);
  if (action === "setCasterTypeOverride") return setCasterTypeOverride(actor, value);

  if (!actor.getFlag(MODULE_ID, "enabled")) {
    return ui.notifications.warn("Enable Eldyr Arcana on this character first.");
  }

  const arcanaList = game.settings.get(MODULE_ID, "arcanaList") || {};
  if (key && !arcanaList[key]) return;

  const earned = Number(actor.getFlag(MODULE_ID, "kpEarned") ?? 0);
  let spent = Number(actor.getFlag(MODULE_ID, "kpSpent") ?? 0);

  const concepts = foundry.utils.deepClone(actor.getFlag(MODULE_ID, "concepts") ?? initConceptMap(arcanaList));
  const specialistUnlocked = foundry.utils.deepClone(actor.getFlag(MODULE_ID, "specialistUnlocked") ?? {});

  const current = Number(concepts[key] ?? 0);

  if (action === "plus") {
    if (spent >= earned) return ui.notifications.warn("No Knowledge Points remaining.");

    const next = current + 1;
    if (next > 6) return;

    // Gate above 3 behind Specialist
    if (next > 3 && !specialistUnlocked[key]) {
      return ui.notifications.warn("Specialist knowledge required to raise this Arcana above 3.");
    }

    concepts[key] = next;
    spent += 1;
  }

  if (action === "minus") {
    if (current <= 0) return;

    // If already above 3 and you un-check specialist, we don't auto-drop — user can decrement.
    concepts[key] = current - 1;
    spent = Math.max(0, spent - 1);
  }

  if (action === "toggleSpecialist") {
    specialistUnlocked[key] = !specialistUnlocked[key];
  }

  await actor.update({
    [`flags.${MODULE_ID}.concepts`]: concepts,
    [`flags.${MODULE_ID}.specialistUnlocked`]: specialistUnlocked,
    [`flags.${MODULE_ID}.kpSpent`]: spent
  });
}

async function enableForActor(actor) {
  const arcanaList = game.settings.get(MODULE_ID, "arcanaList") || {};
  const level = Number(actor.system?.details?.level ?? 1);

  const perLevelMode = game.settings.get(MODULE_ID, "perLevelMode");
  const casterType = resolveCasterType(actor);
  const { ability, mod } = getSpellcastingAbilityAndMod(actor);

  const kpPerLevel = computeKpPerLevel(mod, casterType);

  // Grant retroactively: current level * per-level award.
  // (This makes it usable on existing characters instantly.)
  const kpEarned = Math.max(0, level) * kpPerLevel;

  // If the actor already has Eldyr data (e.g. they previously disabled it),
  // preserve their spent KP + concept progress instead of resetting.
  const existingConcepts = actor.getFlag(MODULE_ID, "concepts");
  const existingSpecialist = actor.getFlag(MODULE_ID, "specialistUnlocked");
  const existingSpent = Number(actor.getFlag(MODULE_ID, "kpSpent") ?? 0);

  const update = {
    [`flags.${MODULE_ID}.enabled`]: true,
    [`flags.${MODULE_ID}.casterType`]: casterType,
    [`flags.${MODULE_ID}.spellcastingAbility`]: ability ?? null,
    [`flags.${MODULE_ID}.kpPerLevel`]: perLevelMode === "fixed" ? kpPerLevel : null,
    [`flags.${MODULE_ID}.kpEarned`]: kpEarned,
    [`flags.${MODULE_ID}.kpSpent`]: Number.isFinite(existingSpent) ? existingSpent : 0,
    [`flags.${MODULE_ID}.concepts`]: (existingConcepts && typeof existingConcepts === "object") ? existingConcepts : initConceptMap(arcanaList),
    [`flags.${MODULE_ID}.specialistUnlocked`]: (existingSpecialist && typeof existingSpecialist === "object") ? existingSpecialist : {}
  };

  // If recalc mode, we still store kpPerLevel the first time for display, but it can be recalculated.
  if (perLevelMode === "recalc") update[`flags.${MODULE_ID}.kpPerLevel`] = kpPerLevel;

  await actor.update(update);
  const spent = Number(update[`flags.${MODULE_ID}.kpSpent`] ?? 0);
  if (spent > kpEarned) {
    ui.notifications.warn("Eldyr Arcana enabled, but your spent KP exceeds the newly calculated total earned. You may need to adjust." );
  } else {
    ui.notifications.info("Eldyr Arcana enabled for this character.");
  }
}

async function disableForActor(actor) {
  await actor.unsetFlag(MODULE_ID, "enabled");
  ui.notifications.info("Eldyr Arcana disabled (data kept in flags). You can re-enable anytime.");
}


async function setCasterTypeOverride(actor, value) {
  // Workflow: choose caster type BEFORE enabling. Once enabled, it's locked.
  if (actor.getFlag(MODULE_ID, "enabled")) {
    return ui.notifications.warn(
      "Caster type is locked for this character. Disable Eldyr Arcana to change it, then re-enable."
    );
  }

  const v = (value ?? "").toString().trim().toLowerCase();
  if (!v || v === "auto") {
    await actor.unsetFlag(MODULE_ID, "casterTypeOverride");
    ui.notifications.info("Caster type set to auto-detect (will apply when enabling Eldyr Arcana).");
  } else if (v === "full" || v === "other") {
    await actor.setFlag(MODULE_ID, "casterTypeOverride", v);
    ui.notifications.info(`Caster type set to: ${v} (will apply when enabling Eldyr Arcana).`);
  } else {
    return;
  }
}

async function recalcForActor(actor) {
  if (!actor.getFlag(MODULE_ID, "enabled")) return;

  // Always recalculate from *current* actor data (spellcasting ability + modifier + detected caster type).
  const { ability, mod } = getSpellcastingAbilityAndMod(actor);
  const casterType = resolveCasterType(actor);
  const kpPerLevel = computeKpPerLevel(mod, casterType);

  const level = Number(actor.system?.details?.level ?? 0);
  const kpEarned = Math.max(0, level) * kpPerLevel;

  // Single update to avoid race conditions with multiple setFlag calls.
  const update = {
    [`flags.${MODULE_ID}.kpPerLevel`]: kpPerLevel,
    [`flags.${MODULE_ID}.casterType`]: casterType,
    [`flags.${MODULE_ID}.spellcastingAbility`]: ability ?? null,
    [`flags.${MODULE_ID}.kpEarned`]: kpEarned
  };

  await actor.update(update);

  const spent = Number(actor.getFlag(MODULE_ID, "kpSpent") ?? 0);
  if (spent > kpEarned) {
    ui.notifications.warn(`Recalculated KP/level = ${kpPerLevel} (${casterType} caster, mod ${mod}). Spent KP exceeds new total earned.`);
  } else {
    ui.notifications.info(`Recalculated KP/level = ${kpPerLevel} (${casterType} caster, mod ${mod}).`);
  }
}
