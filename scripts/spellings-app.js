import { MODULE_ID, getSetting, setSetting } from './settings.js';
import { botRequest } from './api.js';
import { spellingRows, withCharacters, withHeardNames } from './lib/assistant-notes.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** GM window: how the live assistant writes the names of speakers (as on Discord) and characters. */
export class SpellingsApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-spellings`,
    tag: 'form',
    classes: ['squire-setup'],
    window: { title: 'SQUIRE.Assistant.Spellings.Title', icon: 'fa-solid fa-language', resizable: true },
    position: { width: 480, height: 'auto' },
    form: { handler: SpellingsApp.#onSubmit, closeOnSubmit: true, submitOnChange: false },
    actions: { addRow: SpellingsApp.#onAddRow, removeRow: SpellingsApp.#onRemoveRow },
  };

  static PARTS = { form: { template: `modules/${MODULE_ID}/templates/spellings.hbs` } };

  /** Rows as shown, unsaved edits included; null until the window opens. */
  #rows = null;

  async _prepareContext() {
    if (!this.#rows) {
      const heard = withHeardNames(getSetting('assistantNames') ?? [], await SpellingsApp.#recentLines());
      this.#rows = withCharacters(heard, SpellingsApp.#characters());
      if (!this.#rows.length) this.#rows.push({ name: '', spelled: '' });
    }
    return { rows: this.#rows };
  }

  /** The characters to suggest: the party's (systems that have one) and those the players are assigned. */
  static #characters() {
    const party = [...(game.actors.party?.members ?? [])].filter((a) => a?.type === 'character');
    const assigned = game.users.filter((u) => !u.isGM && u.character).map((u) => u.character);
    return [...party, ...assigned].map((a) => a.name);
  }

  /** The table talk the bot heard last, to suggest speakers. Only a convenience: none when the bot is off. */
  static async #recentLines() {
    try {
      return (await botRequest('GET', `/api/assistant/status?world=${encodeURIComponent(game.world.id)}`)).lines;
    } catch {
      return [];
    }
  }

  _onClose(options) {
    this.#rows = null;
    super._onClose?.(options);
  }

  /** The rows as typed right now. */
  #typed() {
    return [...this.element.querySelectorAll('[data-spelling-row]')].map((row) => ({
      name: row.querySelector('[data-field="name"]').value,
      spelled: row.querySelector('[data-field="spelled"]').value,
    }));
  }

  static async #onAddRow() {
    this.#rows = [...this.#typed(), { name: '', spelled: '' }];
    await this.render();
    this.element.querySelector('[data-spelling-row]:last-child [data-field="name"]')?.focus();
  }

  static async #onRemoveRow(event, target) {
    const index = Number(target.dataset.index);
    this.#rows = this.#typed().filter((_, i) => i !== index);
    await this.render();
  }

  static async #onSubmit() {
    await setSetting('assistantNames', spellingRows(this.#typed()));
    ui.notifications.info(game.i18n.localize('SQUIRE.Assistant.Spellings.Saved'));
  }
}
