import { MODULE_ID, getSetting, setSetting } from './settings.js';
import { discordIds, validateMappings } from './lib/mapping.js';
import { syncNow, syncState } from './sync.js';
import { getAdapter } from './adapters/index.js';
import { botRequest } from './api.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class MappingApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-setup`,
    tag: 'form',
    classes: ['squire-setup'],
    window: { title: 'SQUIRE.Setup.Title', icon: 'fa-brands fa-discord', resizable: true },
    position: { width: 640, height: 'auto' },
    form: { handler: MappingApp.#onSubmit, closeOnSubmit: false, submitOnChange: false },
    actions: { syncNow: MappingApp.#onSyncNow, disconnect: MappingApp.#onDisconnect },
  };

  static PARTS = { form: { template: `modules/${MODULE_ID}/templates/mapping.hbs` } };

  #syncHook = null;

  async _prepareContext() {
    const mappings = getSetting('mappings') ?? [];
    const byUser = new Map(mappings.map((m) => [m.foundryUserId, m]));
    const pcTypes = (await getAdapter(game.system.id))?.pcTypes ?? ['character'];
    const rows = game.users
      .filter((u) => !u.isGM)
      .map((user) => {
        const m = byUser.get(user.id) ?? {};
        const owned = game.actors.filter((a) => pcTypes.includes(a.type) && a.testUserPermission(user, 'OWNER'));
        return {
          userId: user.id,
          userName: user.name,
          discordId: m.discordId ?? '',
          actorId: m.actorId ?? '',
          assignedName: user.character?.name ?? null,
          actors: owned.map((a) => ({ id: a.id, name: a.name, selected: a.id === m.actorId })),
        };
      });
    return {
      botUrl: getSetting('botUrl'),
      botToken: getSetting('botToken'),
      channels: getSetting('channels'),
      gmIds: getSetting('gmIds'),
      rows,
      syncStatus: syncState.lastError
        ? syncState.lastError
        : syncState.lastSync
          ? game.i18n.format('SQUIRE.Setup.LastSync', { time: syncState.lastSync.toLocaleTimeString() })
          : game.i18n.localize('SQUIRE.Setup.NeverSynced'),
      syncError: !!syncState.lastError,
    };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.#syncHook = Hooks.on(`${MODULE_ID}.synced`, () => this.render());
  }

  _onClose(options) {
    if (this.#syncHook !== null) Hooks.off(`${MODULE_ID}.synced`, this.#syncHook);
    super._onClose?.(options);
  }

  static async #onSubmit(event, form, formData) {
    const data = foundry.utils.expandObject(formData.object);
    const rows = Object.entries(data.rows ?? {}).map(([foundryUserId, r]) => ({
      foundryUserId,
      discordId: String(r.discordId ?? '').trim(),
      actorId: r.actorId || null,
    }));
    const resolved = rows.map((r) => ({ ...r, actorId: r.actorId || game.users.get(r.foundryUserId)?.character?.id || null }));
    const check = validateMappings(resolved);
    if (!check.ok) {
      const msg = {
        'bad-id': () => game.i18n.format('SQUIRE.Errors.BadId', { id: check.discordId }),
        'duplicate-discord': () => game.i18n.format('SQUIRE.Errors.DuplicateDiscord', { id: check.discordId }),
        'duplicate-actor': () => game.i18n.format('SQUIRE.Errors.DuplicateActor', { name: game.actors.get(check.actorId)?.name ?? check.actorId }),
      }[check.error]();
      ui.notifications.error(msg);
      return;
    }
    const gms = discordIds(data.gmIds);
    if (gms.bad) {
      ui.notifications.error(game.i18n.format('SQUIRE.Errors.BadId', { id: gms.bad }));
      return;
    }
    await setSetting('botUrl', String(data.botUrl ?? '').trim());
    await setSetting('botToken', String(data.botToken ?? '').trim());
    const channels = String(data.channels ?? '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    const badChannel = channels.find((c) => !/^\d{17,20}$/.test(c));
    if (badChannel) {
      ui.notifications.error(game.i18n.format('SQUIRE.Errors.BadChannel', { id: badChannel }));
      return;
    }
    await setSetting('channels', channels.join(', '));
    await setSetting('gmIds', gms.ids.join(', '));
    await setSetting('mappings', rows.filter((r) => r.discordId));
    ui.notifications.info(game.i18n.localize('SQUIRE.Setup.Saved'));
    await syncNow();
  }

  static async #onDisconnect() {
    try {
      await botRequest('DELETE', `/api/snapshot/${encodeURIComponent(game.world.id)}`);
      await setSetting('autoSync', false);
      ui.notifications.info(game.i18n.localize('SQUIRE.Setup.Disconnected'));
    } catch (err) {
      ui.notifications.error(`Squire: ${err.message}`);
    }
  }

  static async #onSyncNow() {
    const res = await syncNow();
    if (!res.ok) ui.notifications.error(`Squire: ${res.error}`);
  }
}
