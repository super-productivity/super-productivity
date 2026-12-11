// Server without SMTP (#10591): owner setup with the code from the server log,
// sign-up from an invite link, and the owner's invite links. Loaded after app.js,
// whose helpers (state, showToken, showMessage, hideMessage, setLoading,
// readTermsAccepted) it uses, and only on such servers.

const PRIVATE_API = '/api';

// The invite link carries its token in the fragment, which never reaches a
// server log or a Referer header. Drop it from the address bar right away.
const INVITE_HASH = window.location.hash.startsWith('#invite=')
  ? window.location.hash.slice('#invite='.length)
  : undefined;
if (INVITE_HASH !== undefined) {
  history.replaceState(null, '', window.location.pathname + window.location.search);
}
const INVITE_TOKEN =
  INVITE_HASH && /^[A-Za-z0-9_-]{43}$/.test(INVITE_HASH) ? INVITE_HASH : undefined;

const privateEl = (id) => document.getElementById(id);

function showAuthForm(id) {
  document.querySelectorAll('.auth-form').forEach((form) => {
    form.classList.toggle('active', form.id === id);
  });
}

async function requestJson(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${PRIVATE_API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

/**
 * Creates the account and its passkey; `prefix` is /setup or /invites. An answer
 * with `goneStatus` (setup done, invite used up) leads back to the login form.
 */
async function createPasskeyAccount(prefix, body, goneStatus) {
  setLoading(true);
  hideMessage();
  const failed = (res, fallback) => {
    if (res.status === goneStatus) showAuthForm('login-form');
    return new Error(res.data.error || fallback);
  };
  try {
    const options = await requestJson('POST', `${prefix}/passkey/options`, body);
    if (!options.ok) {
      throw failed(options, 'Could not start the passkey registration');
    }
    showMessage(
      'Please follow your browser/device prompt to create a passkey...',
      'success',
    );
    const credential = await SimpleWebAuthnBrowser.startRegistration({
      optionsJSON: options.data,
    });
    const created = await requestJson('POST', `${prefix}/passkey/verify`, {
      ...body,
      credential,
    });
    if (!created.ok) throw failed(created, 'Registration failed');
    showAuthForm('login-form');
    showToken(created.data.token);
  } catch (err) {
    console.error('Account creation failed:', err);
    showMessage(
      err.name === 'NotAllowedError'
        ? 'Passkey registration was cancelled'
        : err.message || 'Registration failed',
      'error',
    );
  } finally {
    setLoading(false);
  }
}

privateEl('setup-btn').addEventListener('click', () => {
  const code = privateEl('setup-code').value.trim();
  const name = privateEl('setup-name').value.trim();
  if (!code || !name) {
    showMessage('Please enter the setup code and your name', 'error');
    return;
  }
  // 409: the server has an owner already.
  createPasskeyAccount('/setup', { code, name }, 409);
});

privateEl('invite-btn').addEventListener('click', () => {
  const name = privateEl('invite-name').value.trim();
  const termsAccepted = readTermsAccepted();
  if (!name) {
    showMessage('Please choose a name', 'error');
    return;
  }
  if (termsAccepted === false) {
    showMessage('You must accept the linked legal documents to register', 'error');
    return;
  }
  // 404: the invite is used up, expired or revoked (409 is a taken name).
  createPasskeyAccount('/invites', { invite: INVITE_TOKEN, name, termsAccepted }, 404);
});

// Enter in a field submits the form, which would reload the page and drop the
// invite or sign-in request; click the form's button instead.
[
  ['login-form', 'login-passkey-btn'],
  ['setup-form', 'setup-btn'],
  ['invite-form', 'invite-btn'],
].forEach(([formId, buttonId]) => {
  privateEl(formId).addEventListener('submit', (e) => {
    e.preventDefault();
    privateEl(buttonId).click();
  });
});

(async function choosePrivateInstallForm() {
  if (INVITE_TOKEN) {
    showAuthForm('invite-form');
    return;
  }
  if (INVITE_HASH !== undefined) {
    showMessage(
      'This invite link is incomplete. Copy the whole link and try again.',
      'error',
    );
  }
  try {
    const { data } = await requestJson('GET', '/setup/status');
    if (data.setupRequired) showAuthForm('setup-form');
  } catch (err) {
    console.warn('Could not check whether this server is set up', err);
  }
})();

// --- Invite links (owner only) ---

async function loadInvites() {
  const section = privateEl('invites-section');
  if (!state.token) return;
  const { ok, data } = await requestJson('GET', '/invites', undefined, state.token);
  section.classList.toggle('hidden', !ok);
  if (ok) renderInvites(data.invites);
}

function renderInvites(invites) {
  privateEl('invite-list').replaceChildren(
    ...invites.map((invite) => {
      const item = document.createElement('li');
      item.textContent = `Open invite, expires ${new Date(invite.expiresAt).toLocaleString()} `;
      const revoke = document.createElement('button');
      revoke.className = 'btn text-only';
      revoke.textContent = 'Revoke';
      revoke.addEventListener('click', () => revokeInvite(invite.id));
      item.append(revoke);
      return item;
    }),
  );
}

async function createInviteLink() {
  hideMessage();
  const { ok, data } = await requestJson('POST', '/invites', undefined, state.token);
  if (!ok) {
    showMessage(data.error || 'Could not create an invite link', 'error');
    return;
  }
  privateEl('invite-link').value = data.url;
  privateEl('invite-link-box').classList.remove('hidden');
  privateEl('invite-link').select();
  showMessage('Invite link created. Copy it and send it to one person.', 'success');
  await loadInvites();
}

async function revokeInvite(id) {
  hideMessage();
  const { ok, data } = await requestJson(
    'DELETE',
    `/invites/${encodeURIComponent(id)}`,
    undefined,
    state.token,
  );
  if (!ok) showMessage(data.error || 'Could not revoke the invite link', 'error');
  privateEl('invite-link-box').classList.add('hidden');
  await loadInvites();
}

privateEl('create-invite-btn').addEventListener('click', createInviteLink);
privateEl('account-settings-btn').addEventListener('click', loadInvites);
