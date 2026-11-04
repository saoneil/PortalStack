function logInteraction(action, details) {
  var payload = { interaction: Object.assign({ action: action, page: 'login' }, details || {}) };
  fetch('/api/public-log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).catch(function() {});
}

function showLoginMessage(title, message) {
  if (typeof showPortalMessage === 'function') {
    return showPortalMessage({ title: title, message: message });
  }
  window.alert(message || title);
  return Promise.resolve();
}

logInteraction('page_view', { description: 'Login page loaded' });

document.getElementById('loginForm').addEventListener('submit', function(e) {
  e.preventDefault();
  var form = this;
  var client = form.querySelector('[name="client"]').value;
  var username = form.querySelector('[name="username"]').value;
  var password = form.querySelector('[name="password"]').value;
  logInteraction('login_attempt', { client: client, username: username });

  fetch('/index', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client: client, username: username, password: password })
  })
  .then(function(res) {
    return res.text().then(function(text) {
      var data = {};
      try {
        var parsed = text ? JSON.parse(text) : {};
        if (typeof parsed === 'string') data = { error: parsed };
        else if (parsed && typeof parsed === 'object') data = parsed;
      } catch (err) {
        data = { error: (text && String(text).trim()) || '' };
      }
      if (res.status === 429 && !data.error) {
        data.error = 'Too many login attempts. Please try again in 10 minutes';
      }
      return { ok: res.ok, status: res.status, data: data };
    });
  })
  .then(function(result) {
    if (result.data.success && result.data.redirect) {
      logInteraction('login_success', { client: client, username: username });
      var preferredLanguage = result.data.preferredLanguage;
      if (preferredLanguage && window.PMA_I18N && typeof window.PMA_I18N.setLang === 'function') {
        window.PMA_I18N.setLang(preferredLanguage, { skipApply: true });
      } else if (preferredLanguage) {
        try { localStorage.setItem('pma_lang', preferredLanguage); } catch (err) {}
      }
      window.location.href = result.data.redirect;
    } else {
      var errMsg = result.data.error || 'Login failed. Please try again.';
      var title = result.status === 429 ? 'too many attempts' : 'login failed';
      logInteraction('login_error', {
        client: client,
        username: username,
        error: errMsg,
        status: result.status
      });
      showLoginMessage(title, errMsg);
    }
  })
  .catch(function() {
    logInteraction('login_error', { client: client, username: username, error: 'network' });
    showLoginMessage('connection error', 'Unable to reach the server. Please try again shortly.');
  });
});

var backToPortalBtn = document.getElementById('backToPortalBtn');
if (backToPortalBtn) {
  backToPortalBtn.addEventListener('click', function() {
    logInteraction('navigate_back_to_portal', { description: 'User clicked back to portal button' });
  });
}

var createAccountBtn = document.getElementById('createAccountBtn');
if (createAccountBtn) {
  createAccountBtn.addEventListener('click', function() {
    logInteraction('navigate_create_account', { description: 'User clicked create account button' });
  });
}
