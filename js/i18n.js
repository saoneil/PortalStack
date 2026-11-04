(function (root) {
  var STORAGE_KEY = 'pma_lang';
  var DEFAULT_LANG = 'en';
  var LANGS = [
    { code: 'en', label: 'English' },
    { code: 'es', label: 'Espanol' },
    { code: 'fr', label: 'Francais' },
    { code: 'it', label: 'Italiano' },
    { code: 'ja', label: '日本語' },
    { code: 'pl', label: 'Polski' },
    { code: 'nl', label: 'Nederlands' },
    { code: 'ms', label: 'Bahasa Melayu' },
    { code: 'ru', label: 'Русский' },
    { code: 'am', label: 'አማርኛ' }
  ];
  var LANG_CODES = LANGS.map(function (l) { return l.code; });
  var catalog = null;
  var currentLang = DEFAULT_LANG;
  var readyPromise = null;
  var changeListeners = [];

  function isValidLang(code) {
    return LANG_CODES.indexOf(code) !== -1;
  }

  function getStoredLang() {
    try {
      var stored = localStorage.getItem(STORAGE_KEY);
      if (stored && isValidLang(stored)) return stored;
    } catch (e) {}
    return DEFAULT_LANG;
  }

  function persistLang(code) {
    try {
      localStorage.setItem(STORAGE_KEY, code);
    } catch (e) {}
  }

  function getByPath(obj, path) {
    if (!obj || !path) return undefined;
    var parts = String(path).split('.');
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  function interpolate(str, params) {
    if (!params || typeof str !== 'string') return str;
    return str.replace(/\{(\w+)\}/g, function (_, key) {
      return params[key] != null ? String(params[key]) : '{' + key + '}';
    });
  }

  function t(key, params) {
    var pack = catalog && catalog[currentLang];
    var fallback = catalog && catalog[DEFAULT_LANG];
    var val = getByPath(pack, key);
    if (val == null) val = getByPath(fallback, key);
    if (val == null) return key;
    return interpolate(String(val), params);
  }

  function applyAttr(el, attrName, key) {
    if (!key) return;
    var translated = t(key);
    if (attrName === 'text') {
      el.textContent = translated;
    } else if (attrName === 'html') {
      el.innerHTML = translated;
    } else {
      el.setAttribute(attrName, translated);
    }
  }

  function applyI18n(root) {
    var scope = root || document;
    if (!scope || !scope.querySelectorAll) return;

    scope.querySelectorAll('[data-i18n]').forEach(function (el) {
      var key = el.getAttribute('data-i18n');
      if (el.tagName === 'TITLE') {
        document.title = t(key);
      } else {
        applyAttr(el, 'text', key);
      }
    });
    scope.querySelectorAll('[data-i18n-html]').forEach(function (el) {
      applyAttr(el, 'html', el.getAttribute('data-i18n-html'));
    });
    scope.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
      applyAttr(el, 'placeholder', el.getAttribute('data-i18n-placeholder'));
    });
    scope.querySelectorAll('[data-i18n-aria-label]').forEach(function (el) {
      applyAttr(el, 'aria-label', el.getAttribute('data-i18n-aria-label'));
    });
    scope.querySelectorAll('[data-i18n-title]').forEach(function (el) {
      applyAttr(el, 'title', el.getAttribute('data-i18n-title'));
    });
    scope.querySelectorAll('[data-i18n-value]').forEach(function (el) {
      applyAttr(el, 'value', el.getAttribute('data-i18n-value'));
    });

    document.documentElement.setAttribute('lang', currentLang === 'am' ? 'am' : currentLang);

    scope.querySelectorAll('select[data-i18n-lang-select]').forEach(function (sel) {
      if (sel.value !== currentLang) sel.value = currentLang;
    });
  }

  function fillLangSelect(selectEl) {
    if (!selectEl) return;
    var previous = selectEl.value;
    selectEl.innerHTML = '';
    LANGS.forEach(function (lang) {
      var opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = lang.label;
      selectEl.appendChild(opt);
    });
    selectEl.setAttribute('data-i18n-lang-select', '1');
    selectEl.value = isValidLang(previous) ? previous : currentLang;
  }

  function notifyChange() {
    changeListeners.forEach(function (fn) {
      try { fn(currentLang); } catch (e) {}
    });
    try {
      document.dispatchEvent(new CustomEvent('pma:langchange', { detail: { lang: currentLang } }));
    } catch (e) {}
  }

  function setLang(code, options) {
    var opts = options || {};
    var next = isValidLang(code) ? code : DEFAULT_LANG;
    var changed = next !== currentLang;
    currentLang = next;
    persistLang(next);
    if (!opts.skipApply) applyI18n(document);
    if (changed || opts.forceNotify) notifyChange();
    return currentLang;
  }

  function getLang() {
    return currentLang;
  }

  function pricingFileLang(code) {
    var lang = isValidLang(code) ? code : DEFAULT_LANG;
    if (lang === 'am') return 'en';
    return lang;
  }

  function onLangChange(fn) {
    if (typeof fn === 'function') changeListeners.push(fn);
  }

  function loadCatalog() {
    if (readyPromise) return readyPromise;
    readyPromise = fetch('/js/i18n/translations.json', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('Unable to load translations');
        return res.json();
      })
      .then(function (json) {
        catalog = json || {};
        currentLang = getStoredLang();
        applyI18n(document);
        return api;
      })
      .catch(function () {
        catalog = catalog || { en: {} };
        currentLang = getStoredLang();
        applyI18n(document);
        return api;
      });
    return readyPromise;
  }

  function bindLangSelect(selectEl, onChange) {
    if (!selectEl) return;
    fillLangSelect(selectEl);
    selectEl.value = currentLang;
    selectEl.addEventListener('change', function () {
      var lang = selectEl.value || DEFAULT_LANG;
      setLang(lang);
      if (typeof onChange === 'function') onChange(lang);
    });
  }

  function ready(cb) {
    return loadCatalog().then(function () {
      if (typeof cb === 'function') cb(api);
      return api;
    });
  }

  var api = {
    LANGS: LANGS,
    STORAGE_KEY: STORAGE_KEY,
    t: t,
    applyI18n: applyI18n,
    setLang: setLang,
    getLang: getLang,
    pricingFileLang: pricingFileLang,
    fillLangSelect: fillLangSelect,
    bindLangSelect: bindLangSelect,
    onLangChange: onLangChange,
    ready: ready,
    loadCatalog: loadCatalog
  };

  root.PMA_I18N = api;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { loadCatalog(); });
    } else {
      loadCatalog();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
