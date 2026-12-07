import { MODULE_ID, getSetting, setSetting } from './settings.js';
import { itemPacks, selectedPacks, uploadSearchIndex, searchState } from './search-sync.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** GM window: which compendiums /search can read, and an Upload now button. */
export class SearchApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-search`,
    tag: 'form',
    classes: ['squire-setup'],
    window: { title: 'SQUIRE.Search.Title', icon: 'fa-solid fa-magnifying-glass', resizable: true },
    position: { width: 520, height: 640 },
    form: { handler: SearchApp.#onSubmit, closeOnSubmit: false, submitOnChange: false },
    actions: {
      upload: SearchApp.#onUpload,
      checkAll: function (event, target) { this.#checkGroup(target.dataset.group, true); },
      checkNone: function (event, target) { this.#checkGroup(target.dataset.group, false); },
    },
  };

  static PARTS = { form: { template: `modules/${MODULE_ID}/templates/search.hbs`, scrollable: ['.squire-packs'] } };

  #hook = null;
  /** Unsaved ticks and the filter text survive the re-renders that upload progress triggers. */
  #draft = new Map();
  #filter = '';

  async _prepareContext() {
    const chosen = new Set(selectedPacks());
    const groups = new Map();
    for (const p of itemPacks()) {
      if (!groups.has(p.packageLabel)) groups.set(p.packageLabel, []);
      const checked = this.#draft.has(p.collection) ? this.#draft.get(p.collection) : chosen.has(p.collection);
      groups.get(p.packageLabel).push({ id: p.collection, label: p.label, checked });
    }
    const last = getSetting('searchLast') ?? {};
    const progress = searchState.progress;
    return {
      groups: [...groups].map(([label, packs]) => ({
        label,
        packs: packs.sort((a, b) => a.label.localeCompare(b.label)),
        checkedCount: packs.filter((p) => p.checked).length,
      })),
      running: searchState.running,
      status: searchState.running
        ? game.i18n.format('SQUIRE.Search.Progress', { done: progress?.done ?? 0, total: progress?.total ?? 0, label: progress?.label ?? '' })
        : last.at
          ? game.i18n.format('SQUIRE.Search.LastUpload', { entries: last.entries, packs: last.packs, time: new Date(last.at).toLocaleString() })
          : game.i18n.localize('SQUIRE.Search.Never'),
    };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.#hook = Hooks.on(`${MODULE_ID}.searchProgress`, () => this.render());
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const filter = this.element.querySelector('.squire-filter');
    filter.value = this.#filter;
    filter.addEventListener('input', () => {
      this.#filter = filter.value;
      this.#applyFilter();
    });
    this.element.querySelectorAll('.squire-pack input').forEach((box) =>
      box.addEventListener('change', () => {
        this.#draft.set(box.name.slice(5), box.checked);
        this.#updateCounts();
      }));
    this.#applyFilter();
  }

  /** Hides compendiums (and whole groups) that don't match the filter text. */
  #applyFilter() {
    const q = this.#filter.trim().toLocaleLowerCase();
    for (const group of this.element.querySelectorAll('.squire-group')) {
      let shown = 0;
      for (const row of group.querySelectorAll('.squire-pack')) {
        const match = !q || row.dataset.label.toLocaleLowerCase().includes(q);
        row.hidden = !match;
        if (match) shown++;
      }
      group.hidden = shown === 0;
    }
  }

  /** Ticks or clears every visible compendium in one group. */
  #checkGroup(index, checked) {
    const list = this.element.querySelector(`.squire-group-list[data-group="${index}"]`);
    for (const row of list?.querySelectorAll('.squire-pack') ?? []) {
      if (row.hidden) continue;
      const box = row.querySelector('input');
      box.checked = checked;
      this.#draft.set(box.name.slice(5), checked);
    }
    this.#updateCounts();
  }

  #updateCounts() {
    for (const group of this.element.querySelectorAll('.squire-group')) {
      const boxes = [...group.querySelectorAll('.squire-pack input')];
      group.querySelector('.squire-count').textContent = `${boxes.filter((b) => b.checked).length} / ${boxes.length}`;
    }
  }

  _onClose(options) {
    if (this.#hook !== null) Hooks.off(`${MODULE_ID}.searchProgress`, this.#hook);
    super._onClose?.(options);
  }

  static async #onSubmit(event, form, formData) {
    const packs = Object.entries(formData.object)
      .filter(([k, v]) => k.startsWith('pack.') && v)
      .map(([k]) => k.slice(5));
    await setSetting('searchPacks', { chosen: true, packs });
    this.#draft.clear();
    const res = await uploadSearchIndex();
    if (!res.ok) ui.notifications.error(`Squire: ${res.error}`);
  }

  static async #onUpload() {
    const res = await uploadSearchIndex();
    if (!res.ok) ui.notifications.error(`Squire: ${res.error}`);
  }
}
