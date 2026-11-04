/**
 * Portal-styled notice modal for login / signup pages.
 * Requires #portalMessageOverlay markup on the page.
 */
function showPortalMessage(options) {
  var opts = options || {};
  var t = (window.PMA_I18N && window.PMA_I18N.t) ? window.PMA_I18N.t : function (k) { return k; };
  var title = opts.title || t('chrome.notice');
  var message = opts.message || '';
  var okLabel = opts.okLabel || t('chrome.ok');

  return new Promise(function (resolve) {
    var overlay = document.getElementById('portalMessageOverlay');
    var titleEl = document.getElementById('portalMessageTitle');
    var textEl = document.getElementById('portalMessageText');
    var okBtn = document.getElementById('portalMessageOkBtn');
    if (!overlay || !okBtn) {
      window.alert(message || title);
      resolve();
      return;
    }

    if (titleEl) titleEl.textContent = title;
    if (textEl) textEl.textContent = message;
    okBtn.textContent = okLabel;
    overlay.hidden = false;

    var cleanup = function () {
      overlay.hidden = true;
      okBtn.removeEventListener('click', onOk);
      overlay.removeEventListener('click', onOverlay);
      document.removeEventListener('keydown', onKey);
      resolve();
    };
    var onOk = function () { cleanup(); };
    var onOverlay = function (evt) {
      if (evt.target === overlay) cleanup();
    };
    var onKey = function (evt) {
      if (evt.key === 'Escape' || evt.key === 'Enter') {
        evt.preventDefault();
        cleanup();
      }
    };

    okBtn.addEventListener('click', onOk);
    overlay.addEventListener('click', onOverlay);
    document.addEventListener('keydown', onKey);
    okBtn.focus();
  });
}
