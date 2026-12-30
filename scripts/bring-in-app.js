import { MODULE_ID } from './settings.js';
import { findChat, pinOf, saveChat } from './assistant-gather.js';
import { escapeHtml } from './lib/assistant-notes.js';

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const t = (key) => game.i18n.localize(`SQUIRE.Assistant.BringIn.${key}`);

/** GM window: paste a conversation (or its summary) from a Claude chat, to pin it in the live assistant. */
export class BringInApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-bring-in`,
    tag: 'form',
    classes: ['squire-setup'],
    window: { title: 'SQUIRE.Assistant.BringIn.Title', icon: 'fa-solid fa-file-import', resizable: true },
    position: { width: 520, height: 'auto' },
    // Closed by hand after saving: a "no" to replacing keeps the pasted text on screen.
    form: { handler: BringInApp.#onSubmit, closeOnSubmit: false, submitOnChange: false },
    actions: { copyRequest: BringInApp.#onCopyRequest },
  };

  static PARTS = { form: { template: `modules/${MODULE_ID}/templates/bring-in.hbs` } };

  #onDone;
  #saving = false;

  /** onDone gets the saved conversation as a pin. */
  constructor({ onDone, ...options } = {}) {
    super(options);
    this.#onDone = onDone;
  }

  static async #onCopyRequest() {
    await game.clipboard.copyPlainText(t('Request'));
    ui.notifications.info(t('RequestCopied'));
  }

  static async #onSubmit(event, form, formData) {
    const name = String(formData.object.name ?? '').trim();
    const text = String(formData.object.text ?? '').trim();
    if (!name || !text) return ui.notifications.warn(t('Missing'));
    if (this.#saving) return;
    this.#saving = true;
    try {
      const existing = findChat(name);
      if (existing) {
        const ok = await DialogV2.confirm({
          window: { title: t('ReplaceTitle') },
          content: `<p>${escapeHtml(game.i18n.format('SQUIRE.Assistant.BringIn.ReplaceConfirm', { name: existing.name }))}</p>`,
          rejectClose: false,
        });
        if (!ok) return;
      }
      const page = await saveChat(name, text);
      await this.#onDone?.(pinOf(page));
      ui.notifications.info(t('Done'));
      await this.close();
    } catch (err) {
      ui.notifications.error(`Squire: ${err?.message ?? err}`);
    } finally {
      this.#saving = false;
    }
  }
}
