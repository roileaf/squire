import { dnd5eRollables, dnd5eTarget } from './dnd5e-build.js';

export const pcTypes = ['character'];

/** Creatures on the active scene that attacks and spells can target: NPC tokens with their AC and rolls. */
export async function targets(scene = game.scenes.active) {
  const out = [];
  for (const token of scene?.tokens ?? []) {
    const actor = token.actor;
    if (!actor || actor.type !== 'npc') continue;
    let creatureRolls = [];
    try {
      creatureRolls = await rollables(actor);
    } catch (err) {
      console.warn(`squire | could not read rolls for ${token.name}`, err);
    }
    const t = dnd5eTarget({
      tokenId: token.id,
      sceneId: scene.id,
      name: token.name,
      img: token.texture?.src ? new URL(token.texture.src, window.location.origin).href : null,
      ac: num(actor.system?.attributes?.ac?.value),
      statuses: [...(actor.statuses ?? [])],
    });
    if (t) out.push({ ...t, rollables: creatureRolls });
  }
  return out;
}

/**
 * Extra per-character data: Heroic Inspiration (reroll button), AC and spell DC (creatures rolling
 * against this PC), and death save marks.
 */
export function actorExtras(actor) {
  const attrs = actor.system?.attributes ?? {};
  const out = { heroPoints: { value: attrs.inspiration ? 1 : 0, max: 1, label: 'Inspiration' }, statuses: [...(actor.statuses ?? [])] };
  const ac = num(attrs.ac?.value);
  if (ac !== null) out.ac = ac;
  const dc = num(attrs.spell?.dc);
  if (dc !== null && actor.items.some((i) => i.type === 'spell')) out.defenseDC = dc;
  if (attrs.death) out.death = { success: num(attrs.death.success) ?? 0, failure: num(attrs.death.failure) ?? 0 };
  return out;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const toHitNumber = (label) => num(String(label ?? '').replace(/\s+/g, '').replace(/^\+/, ''));

function damageParts(activity) {
  return (activity.labels?.damage ?? activity.labels?.damages ?? [])
    .map((d) => ({ formula: String(d.formula ?? '').trim(), type: CONFIG.DND5E.damageTypes?.[d.damageType]?.label ?? d.damageType ?? '' }))
    .filter((d) => d.formula);
}

function toolLabel(key) {
  try {
    return dnd5e.documents.Trait.keyLabel(key, { trait: 'tool' }) || key;
  } catch {
    return CONFIG.DND5E.tools?.[key]?.label ?? key;
  }
}

/** Concentration save bonus and mode (War Caster's advantage, a Con save disadvantage). */
function concentrationData(sys) {
  const c = sys.attributes?.concentration;
  const save = num(c?.save);
  if (save === null || !(num(c?.limit) > 0)) return null;
  const ability = c.ability || CONFIG.DND5E.defaultAbilities?.concentration || 'con';
  const modes = [num(c.roll?.mode) ?? 0, num(sys.abilities?.[ability]?.save?.roll?.mode) ?? 0];
  const mode = modes.some((m) => m > 0) === modes.some((m) => m < 0) ? 0 : modes.find((m) => m !== 0);
  return { save, mode };
}

export async function rollables(actor) {
  const sys = actor.system;
  const abilities = {};
  for (const [id, a] of Object.entries(sys.abilities ?? {})) {
    // roll.mode: the advantage (1) or disadvantage (-1) dnd5e worked out from conditions and effects.
    abilities[id] = {
      label: CONFIG.DND5E.abilities[id]?.label ?? id,
      check: num(a.check?.value ?? a.mod) ?? 0,
      save: num(a.save?.value ?? a.save) ?? 0,
      checkMode: num(a.check?.roll?.mode) ?? 0,
      saveMode: num(a.save?.roll?.mode) ?? 0,
    };
  }
  const skills = {};
  for (const [id, s] of Object.entries(sys.skills ?? {})) {
    skills[id] = { label: CONFIG.DND5E.skills[id]?.label ?? id, total: num(s.total) ?? 0, mode: num(s.roll?.mode) ?? 0, ability: s.ability };
  }
  const tools = {};
  for (const [id, t] of Object.entries(sys.tools ?? {})) tools[id] = { label: toolLabel(id), total: num(t.total) ?? 0 };

  const attacks = [];
  const saveDamage = [];
  for (const item of actor.items) {
    const activities = item.system.activities ? [...item.system.activities] : [];
    const multiple = activities.filter((a) => a.type === 'attack').length > 1;
    for (const act of activities) {
      if (act.type === 'attack') {
        // labels.modifier is the deterministic bonus; labels.toHit can contain dice (e.g. Bless → "+5+1d4").
        const toHit = num(parseInt(act.labels?.modifier, 10)) ?? toHitNumber(act.labels?.toHit);
        if (toHit === null) continue;
        attacks.push({
          id: `${item.id}:${act.id}`,
          name: multiple && act.name ? `${item.name} (${act.name})` : item.name,
          toHit,
          damage: damageParts(act),
          range: act.attack?.type?.value === 'ranged' ? 'ranged' : 'melee',
        });
      } else if (act.type === 'save') {
        // Spells and features with a save (Fireball, Breath Weapon): the bot rolls the targets' saves.
        const damage = damageParts(act);
        const stat = [...(act.save?.ability ?? [])][0];
        const dc = num(act.save?.dc?.value);
        const save = stat && dc !== null ? { stat, dc, onSave: act.damage?.onSave ?? 'half' } : null;
        if (!save && !damage.length) continue;
        if (!save && item.type !== 'spell') continue;
        const saves = activities.filter((a) => a.type === 'save').length;
        saveDamage.push({
          id: saves > 1 ? `${item.id}:${act.id}` : item.id,
          name: saves > 1 && act.name ? `${item.name} (${act.name})` : item.name,
          damage,
          ...(save ? { save } : {}),
        });
      }
    }
  }

  const conMod = num(sys.abilities?.con?.mod) ?? 0;
  const hitDice = Object.values(actor.classes ?? {}).map((cls) => ({ id: cls.identifier ?? cls.id, name: cls.name, denomination: num(String(cls.system.hd?.denomination ?? '').replace(/^d/, '')) ?? 8, conMod }));

  return dnd5eRollables({
    abilities,
    skills,
    tools,
    init: num(sys.attributes?.init?.total),
    initMode: num(sys.attributes?.init?.roll?.mode) ?? 0,
    concentration: concentrationData(sys),
    // 2024 grapple/shove are saves against 8 + Str + proficiency; 2014's are Athletics contests.
    grappleDC: globalThis.dnd5e?.settings?.rulesVersion === 'modern' && actor.type === 'character' ? num(sys.abilities?.str?.dc) : null,
    attacks,
    saveDamage,
    hitDice,
    spellDC: actor.items.some((i) => i.type === 'spell') ? num(sys.attributes?.spell?.dc) : null,
  });
}
