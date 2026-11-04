function tt(key, params) {
  return (window.PMA_I18N && window.PMA_I18N.t) ? window.PMA_I18N.t(key, params) : key;
}

function pricingFileLang(lang) {
  return (window.PMA_I18N && window.PMA_I18N.pricingFileLang)
    ? window.PMA_I18N.pricingFileLang(lang)
    : (lang === 'am' ? 'en' : lang);
}

function logInteraction(action, details) {
  var payload = { interaction: Object.assign({ action: action, page: 'index' }, details || {}) };
  fetch('/api/public-log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).catch(function() {});
}

logInteraction('page_view', { description: 'Portal chooser page loaded' });

document.getElementById('eventRegistrationBtn').addEventListener('click', function() {
  logInteraction('navigate_event_information', { description: 'User clicked Event Information button' });
});

document.getElementById('organizerPortalBtn').addEventListener('click', function() {
  logInteraction('navigate_organizer_portal', { description: 'User clicked Organizer Portal button' });
});

function stripPaymentLinks(container) {
  if (!container) return;
  container.querySelectorAll('a.paypal-link, .paypal-logo').forEach(function(el) {
    el.remove();
  });
  container.querySelectorAll('table').forEach(function(table) {
    table.querySelectorAll('tr').forEach(function(tr) {
      var cells = tr.querySelectorAll('th, td');
      if (cells.length >= 4) {
        cells[cells.length - 1].remove();
      }
      var spanned = tr.querySelector('td[colspan]');
      if (spanned) {
        spanned.colSpan = 3;
      }
    });
  });
  var desc = container.querySelector('#pricingDescription');
  if (desc) {
    desc.textContent = tt('index.compareOptions');
  }
}

function loadPublicPricing(lang) {
  var content = document.getElementById('pricingContent');
  if (!content) return Promise.resolve();
  var fileLang = pricingFileLang(lang);
  content.innerHTML = '<p class="pricing-loading">' + tt('index.loadingPricing') + '</p>';
  return fetch('/html/pricing/pricing_' + fileLang + '.html')
    .then(function(res) {
      if (!res.ok) throw new Error('Unable to load pricing');
      return res.text();
    })
    .then(function(html) {
      var bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      content.innerHTML = bodyMatch ? bodyMatch[1] : html;
      stripPaymentLinks(content);
      enhancePricingForMobile(content);
    })
    .catch(function() {
      content.innerHTML = '<p class="pricing-error">' + tt('index.unablePricing') + '</p>';
    });
}

function getPricingModalLang() {
  var select = document.getElementById('pricingLanguageSelect');
  if (select && select.value) return select.value;
  return 'en';
}

function fillPricingLanguageSelect() {
  var select = document.getElementById('pricingLanguageSelect');
  if (!select || select.options.length) return;
  var langs = (window.PMA_I18N && window.PMA_I18N.LANGS) ? window.PMA_I18N.LANGS : [
    { code: 'en', label: 'English' }
  ];
  langs.forEach(function(lang) {
    var opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = lang.label;
    select.appendChild(opt);
  });
  select.value = 'en';
}

function openPricingModal() {
  var overlay = document.getElementById('pricingOverlay');
  if (!overlay) return;
  logInteraction('open_public_pricing', { description: 'Opened public pricing overlay (no payment links)' });
  fillPricingLanguageSelect();
  overlay.hidden = false;
  loadPublicPricing(getPricingModalLang());
}

function closePricingModal() {
  var overlay = document.getElementById('pricingOverlay');
  if (!overlay) return;
  overlay.hidden = true;
  logInteraction('close_public_pricing', { description: 'Closed public pricing overlay' });
}

document.getElementById('openPricingBtn').addEventListener('click', openPricingModal);
document.getElementById('closePricingBtn').addEventListener('click', closePricingModal);
document.getElementById('pricingOverlay').addEventListener('click', function(evt) {
  if (evt.target === this) closePricingModal();
});
document.addEventListener('keydown', function(evt) {
  if (evt.key !== 'Escape') return;
  var overlay = document.getElementById('pricingOverlay');
  if (overlay && !overlay.hidden) closePricingModal();
});

var pricingLanguageSelect = document.getElementById('pricingLanguageSelect');
if (pricingLanguageSelect) {
  pricingLanguageSelect.addEventListener('change', function() {
    loadPublicPricing(getPricingModalLang());
  });
}

if (window.PMA_I18N) {
  window.PMA_I18N.ready(function(i18n) {
    i18n.applyI18n(document);
  });
}
