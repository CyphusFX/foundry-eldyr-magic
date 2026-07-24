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
    computeKpPerLevel,
    getArcanaIcon,
    addAdHocPoints,
    removeAdHocPoints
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

// V2 actor sheets can emit both renderActorSheetV2 and renderApplicationV2 for the
// same render. Prevent those hooks from racing while the template is being rendered.
const activeArcanaApps = new WeakSet();

async function injectArcanaTab(app, html) {
  let injectionApp = null;

  try {
    // In V2 hooks, html may be an HTMLElement rather than a jQuery object.
    const $html = html?.find ? html : (html ? globalThis.$(html) : null);
    if (!$html?.length) return;

    if (!app || activeArcanaApps.has(app)) return;
    injectionApp = app;
    activeArcanaApps.add(injectionApp);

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
    // Prefer a matching data-group, then match a panel to one of the host nav's tab IDs.
    let $existingTab = $html.find(`.tab[data-group='${group}']`).first();
    if (!$existingTab.length) {
      const hostTabIds = new Set(
        $tabsNav
          .find("[data-tab]")
          .map((_, el) => el.dataset.tab)
          .get()
          .filter((tabId) => tabId && tabId !== "eldyr-magic")
      );
      $existingTab = $html
        .find(".tab[data-tab]")
        .filter((_, el) => hostTabIds.has(el.dataset.tab))
        .first();
    }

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
    // Some sheets don't use helpful class names for the small vertical tab strip, so we also
    // detect "mini" mode by geometry (narrow nav / narrow tab).
    const $ourTab = $tabsNav.find(`[data-tab='eldyr-magic']`);
    $ourTab.addClass("eldyr-magic-tab");

    const navEl = $tabsNav.get(0);
    const tabEl = $ourTab.get(0);
    const navClass = String(navEl?.className ?? "").toLowerCase();
    const parentClass = String($tabsNav.closest("[class]").map((i, e) => e.className).get().join(" ")).toLowerCase();
    const isVertical = String($tabsNav.attr("aria-orientation") ?? "").toLowerCase() === "vertical";

    // Heuristics
    const navWidth = navEl?.getBoundingClientRect?.().width ?? 999;
    const tabWidth = tabEl?.getBoundingClientRect?.().width ?? 999;
    const flexDir = navEl ? getComputedStyle(navEl).flexDirection : "row";
    const isVerticalFlex = String(flexDir).toLowerCase() === "column";
    const isNarrow = navWidth > 0 && navWidth <= 140;
    const isNarrowTab = tabWidth > 0 && tabWidth <= 140;

    const isMiniNav =
      isVertical ||
      isVerticalFlex ||
      isNarrow ||
      isNarrowTab ||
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
    let $panel = $tabContainer.find(panelSelector).first();
    if (!$panel.length) {
      $tabContainer.append(
        `<section class="tab" data-group="${group}" data-tab="eldyr-magic">${contentHtml}</section>`
      );
      $panel = $tabContainer.find(panelSelector).first();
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
        let value;

        if (action === "addAdHocPoints") {
          const $entry = globalThis.$(ev.currentTarget).closest("[data-eldyr-ad-hoc-entry]");
          value = {
            description: $entry.find("[data-eldyr-ad-hoc-description]").val(),
            points: $entry.find("[data-eldyr-ad-hoc-points]").val()
          };
        }

        // Actor updates automatically re-render their open sheets. Capture the active
        // tab before updating so the render hook can restore it without a second render.
        app._eldyrRestoreTab = captureArcanaTabState($html, $tabContainer, $panel, group);
        await handleArcanaAction(actor, action, key, value);
      });

    $html
      .find("[data-eldyr-toggle]")
      .off("change.eldyrMagic")
      .on("change.eldyrMagic", async (ev) => {
        const action = ev.currentTarget.dataset.eldyrToggle;
        const key = ev.currentTarget.dataset.eldyrKey;
        const value = ev.currentTarget.value;
        app._eldyrRestoreTab = captureArcanaTabState($html, $tabContainer, $panel, group);
        await handleArcanaAction(actor, action, key, value);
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
        activateArcanaTab(app, $tabsNav, $tabContainer, group, "eldyr-magic", ev);
      });

    // If the user intentionally switches to another host tab, do not later restore
    // a stale one-shot Eldyr state left by an action which did not update the actor.
    $tabsNav
      .off("click.eldyrMagicCancelRestore")
      .on("click.eldyrMagicCancelRestore", "[data-tab]", (ev) => {
        if (ev.currentTarget.dataset.tab !== "eldyr-magic") delete app._eldyrRestoreTab;
      });

    // If we re-rendered due to an Arcana button click, restore the active tab.
    if (app._eldyrRestoreTab) {
      const restoreState = typeof app._eldyrRestoreTab === "string"
        ? { tabId: app._eldyrRestoreTab, group }
        : app._eldyrRestoreTab;
      delete app._eldyrRestoreTab;

      activateArcanaTab(
        app,
        $tabsNav,
        $tabContainer,
        restoreState.group || group,
        restoreState.tabId || "eldyr-magic"
      );
      restoreArcanaScroll(restoreState, $html, $tabContainer, $panel);
    }
  } catch (e) {
    console.error(`${MODULE_ID} | injectArcanaTab failed`, e);
  } finally {
    if (injectionApp) activeArcanaApps.delete(injectionApp);
  }
}

function getArcanaTabElements($tabsNav, $tabContainer, group) {
  const navItems = $tabsNav
    .find("[data-tab]")
    .toArray()
    .filter((el) => !el.dataset.group || el.dataset.group === group);

  let panels = $tabContainer
    .children(".tab[data-tab]")
    .toArray()
    .filter((el) => !el.dataset.group || el.dataset.group === group);

  // Defensive fallback for sheet skins which wrap their panels one level deeper.
  if (!panels.length) {
    panels = $tabContainer
      .find(".tab[data-tab]")
      .toArray()
      .filter((el) => !el.dataset.group || el.dataset.group === group);
  }

  return { navItems, panels };
}

/**
 * Toggle a complete tab group by tab ID. This deliberately accepts items which
 * omit data-group because several dnd5e sheets only declare the group on <nav>.
 */
export function setActiveTabState(navItems, panels, tabId) {
  for (const item of navItems) {
    const isActive = item.dataset.tab === tabId;
    item.classList.toggle("active", isActive);
    item.setAttribute?.("aria-selected", String(isActive));
  }

  for (const panel of panels) {
    const isActive = panel.dataset.tab === tabId;
    panel.classList.toggle("active", isActive);
  }
}

function findTabsController(app, navElement, group) {
  const tabs = app?._tabs;
  if (!tabs) return null;

  if (!Array.isArray(tabs) && tabs[group]?.activate) return tabs[group];

  const controllers = Array.isArray(tabs) ? tabs : Object.values(tabs);
  return controllers.find((controller) =>
    controller?._nav === navElement ||
    controller?.group === group
  ) ?? null;
}

function activateArcanaTab(app, $tabsNav, $tabContainer, group, tabId, event = null) {
  const navElement = $tabsNav.get(0);

  try {
    if (typeof app?.changeTab === "function") {
      app.changeTab(tabId, group, {
        event: event?.originalEvent ?? event ?? undefined,
        force: true,
        navElement,
        updatePosition: false
      });
    } else if (typeof app?.activateTab === "function") {
      app.activateTab(tabId, { group, triggerCallback: false });
    } else {
      findTabsController(app, navElement, group)?.activate?.(tabId, false);
    }
  } catch (_) {
    // The injected tab may not be registered in a host controller; the DOM fallback below is authoritative.
  }

  const { navItems, panels } = getArcanaTabElements($tabsNav, $tabContainer, group);
  setActiveTabState(navItems, panels, tabId);
}

function getWindowContent($html) {
  if ($html.is?.(".window-content")) return $html;

  const $ancestor = $html.closest?.(".window-content").first();
  if ($ancestor?.length) return $ancestor;

  const $descendant = $html.find?.(".window-content").first();
  return $descendant?.length ? $descendant : null;
}

function captureArcanaTabState($html, $tabContainer, $panel, group) {
  const $windowContent = getWindowContent($html);
  return {
    tabId: "eldyr-magic",
    group,
    scroll: {
      html: Number($html.scrollTop?.() ?? 0),
      windowContent: Number($windowContent?.scrollTop?.() ?? 0),
      tabContainer: Number($tabContainer.scrollTop?.() ?? 0),
      panel: Number($panel.scrollTop?.() ?? 0)
    }
  };
}

function restoreArcanaScroll(state, $html, $tabContainer, $panel) {
  if (!state?.scroll) return;

  const applyScroll = () => {
    $html.scrollTop?.(state.scroll.html ?? 0);
    getWindowContent($html)?.scrollTop?.(state.scroll.windowContent ?? 0);
    $tabContainer.scrollTop?.(state.scroll.tabContainer ?? 0);
    $panel.scrollTop?.(state.scroll.panel ?? 0);
  };

  applyScroll();
  globalThis.requestAnimationFrame?.(applyScroll);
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

const ARCANA_ICONS = Object.freeze({
  acid: "fas fa-vial",
  cold: "fas fa-snowflake",
  earth: "fas fa-mountain",
  fire: "fas fa-fire",
  force: "fas fa-hand-fist",
  lightning: "fas fa-bolt",
  necrotic: "fas fa-skull",
  poison: "fas fa-biohazard",
  psychic: "fas fa-brain",
  radiant: "fas fa-sun",
  thunder: "fas fa-cloud-bolt",
  spatial: "fas fa-compass",
  conjuration: "fas fa-hat-wizard",
  life: "fas fa-heart-pulse",
  mana: "fas fa-wand-magic-sparkles",
  weapon: "fas fa-khanda",
  illusion: "fas fa-masks-theater",
  evocation: "fas fa-explosion",
  abjuration: "fas fa-shield-halved",
  divination: "fas fa-eye",
  enchantment: "fas fa-gem",
  transmutation: "fas fa-atom",
  blood: "fas fa-droplet",
  necromancy: "fas fa-book-skull",
  dunamancy: "fas fa-hourglass-half",
  cryptomancy: "fas fa-key"
});

function getArcanaIcon(key) {
  return ARCANA_ICONS[key] ?? "fas fa-circle-question";
}

function normalizeAdHocPoints(value) {
  if (!Array.isArray(value)) return [];

  return value
    .map((entry, index) => {
      const points = Number(entry?.points);
      const description = String(entry?.description ?? "").trim();

      if (!Number.isSafeInteger(points) || points <= 0 || !description) return null;

      const storedId = String(entry?.id ?? "").trim();
      return {
        id: storedId || `legacy-${index}`,
        points,
        description
      };
    })
    .filter(Boolean);
}

function getAdHocPoints(actor) {
  return normalizeAdHocPoints(actor.getFlag(MODULE_ID, "adHocPoints"));
}

function sumAdHocPoints(entries) {
  return entries.reduce((total, entry) => total + entry.points, 0);
}

function createAdHocPointId() {
  return foundry.utils.randomID();
}

function buildArcanaViewModel(actor, arcanaList) {
  const enabled = !!actor.getFlag(MODULE_ID, "enabled");
  const concepts = actor.getFlag(MODULE_ID, "concepts") ?? {};
  const specialistUnlocked = actor.getFlag(MODULE_ID, "specialistUnlocked") ?? {};
  const adHocPoints = getAdHocPoints(actor);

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
    adHocPoints,
    rows: Object.entries(arcanaList).map(([key, label]) => ({
      key,
      label,
      icon: getArcanaIcon(key),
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

  if (action === "addAdHocPoints") return addAdHocPoints(actor, value);
  if (action === "removeAdHocPoints") return removeAdHocPoints(actor, key);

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

async function addAdHocPoints(actor, input) {
  if (!actor.getFlag(MODULE_ID, "enabled")) {
    return ui.notifications.warn("Enable Eldyr Arcana on this character first.");
  }

  const description = String(input?.description ?? "").trim();
  const points = Number(input?.points);

  if (!description) {
    return ui.notifications.warn("Enter a reason for the ad hoc Knowledge Points.");
  }
  if (description.length > 500) {
    return ui.notifications.warn("The reason for ad hoc Knowledge Points cannot exceed 500 characters.");
  }
  if (!Number.isSafeInteger(points) || points <= 0) {
    return ui.notifications.warn("Ad hoc Knowledge Points must be a positive whole number.");
  }

  const currentEarned = Number(actor.getFlag(MODULE_ID, "kpEarned") ?? 0);
  const earned = Number.isFinite(currentEarned) ? Math.max(0, currentEarned) : 0;
  if (!Number.isSafeInteger(earned + points)) {
    return ui.notifications.warn("That grant would make the Knowledge Point total too large.");
  }

  const entries = getAdHocPoints(actor);
  entries.push({
    id: createAdHocPointId(),
    points,
    description
  });

  await actor.update({
    [`flags.${MODULE_ID}.adHocPoints`]: entries,
    [`flags.${MODULE_ID}.kpEarned`]: earned + points
  });

  ui.notifications.info(`Granted ${points} ad hoc Knowledge Point${points === 1 ? "" : "s"}.`);
}

async function removeAdHocPoints(actor, id) {
  if (!actor.getFlag(MODULE_ID, "enabled")) {
    return ui.notifications.warn("Enable Eldyr Arcana on this character first.");
  }

  const entries = getAdHocPoints(actor);
  const index = entries.findIndex((entry) => entry.id === id);
  if (index < 0) return;

  const removed = entries[index];
  const currentEarned = Number(actor.getFlag(MODULE_ID, "kpEarned") ?? 0);
  const currentSpent = Number(actor.getFlag(MODULE_ID, "kpSpent") ?? 0);
  const earned = Number.isFinite(currentEarned) ? Math.max(0, currentEarned) : 0;
  const spent = Number.isFinite(currentSpent) ? Math.max(0, currentSpent) : 0;
  const remaining = Math.max(0, earned - spent);

  if (remaining < removed.points) {
    const shortfall = removed.points - remaining;
    ui.notifications.warn(
      `This grant cannot be removed because ${shortfall} Knowledge Point${shortfall === 1 ? " is" : "s are"} currently assigned. Unassign at least ${shortfall} point${shortfall === 1 ? "" : "s"} first.`
    );
    return;
  }

  entries.splice(index, 1);
  await actor.update({
    [`flags.${MODULE_ID}.adHocPoints`]: entries,
    [`flags.${MODULE_ID}.kpEarned`]: Math.max(0, earned - removed.points)
  });
  ui.notifications.info(`Removed ${removed.points} unassigned ad hoc Knowledge Point${removed.points === 1 ? "" : "s"}.`);
}

async function enableForActor(actor) {
  const arcanaList = game.settings.get(MODULE_ID, "arcanaList") || {};
  const currentLevel = Number(actor.system?.details?.level ?? 1);
  const level = Number.isFinite(currentLevel) ? Math.max(0, currentLevel) : 0;

  const perLevelMode = game.settings.get(MODULE_ID, "perLevelMode");
  const casterType = resolveCasterType(actor);
  const { ability, mod } = getSpellcastingAbilityAndMod(actor);

  const kpPerLevel = computeKpPerLevel(mod, casterType);

  // Grant retroactively: current level * per-level award.
  // (This makes it usable on existing characters instantly.)
  const adHocPoints = getAdHocPoints(actor);
  const kpEarned = Math.max(0, level * kpPerLevel) + sumAdHocPoints(adHocPoints);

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
    [`flags.${MODULE_ID}.adHocPoints`]: adHocPoints,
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

  const currentLevel = Number(actor.system?.details?.level ?? 0);
  const level = Number.isFinite(currentLevel) ? Math.max(0, currentLevel) : 0;
  const kpEarned = Math.max(0, level * kpPerLevel) + sumAdHocPoints(getAdHocPoints(actor));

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
