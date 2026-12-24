// The static demo mirrors the 1.5.0 chat markup with local preview controls.
(function () {
  function render() {
    const shell = document.querySelector('.dashboard-shell');
    const toggle = document.getElementById('demo-chat-toggle');
    if (!shell || !toggle || shell.querySelector('.terminal-drawer')) return;

    const aside = document.createElement('aside');
    aside.id = 'demo-terminal-drawer';
    aside.className = 'terminal-drawer dock-right';
    aside.setAttribute('aria-label', 'Demo chat');
    aside.innerHTML = `
      <div class="terminal-drawer-header">
        <div class="rail-brand">
          <span class="rail-brand-icon" aria-hidden="true">
            <svg width="17" height="15" viewBox="0 0 22 19" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="16" height="13" rx="3"/><circle cx="8" cy="9.5" r="1.2" fill="currentColor"/><circle cx="14" cy="9.5" r="1.2" fill="currentColor"/><path d="M11 1v2"/></svg>
          </span>
          <span class="rail-brand-name">CataBull AI</span>
        </div>
        <div class="rail-header-actions">
          <button type="button" class="btn btn-ghost rail-header-button" id="chat-new-btn" title="New chat" aria-label="New chat">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
          </button>
          <button type="button" class="btn btn-ghost rail-header-button" id="chat-session-btn" title="Previous sessions" aria-label="Previous sessions" aria-expanded="false" aria-controls="chat-session-menu">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7M3 3v6h6M12 7v5l3 2"/></svg>
          </button>
          <div class="chat-session-menu" id="chat-session-menu" hidden>
            <div class="chat-session-empty">Saved sessions appear in the installed app.</div>
          </div>
          <button type="button" class="btn btn-ghost rail-header-button" id="chat-close" title="Close chat" aria-label="Close chat">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
          </button>
        </div>
      </div>
      <div class="terminal-content">
        <div class="chat-pane">
          <div class="chatui-shell">
            <div class="chat-messages">
              <div class="chat-empty-state">
                <span class="chat-empty-icon" aria-hidden="true">
                  <svg width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12h26a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H17l-7 7v-7H9a3 3 0 0 1-3-3V15a3 3 0 0 1 3-3z"/><circle cx="17" cy="22" r="1.6" fill="currentColor" stroke="none"/><circle cx="22" cy="22" r="1.6" fill="currentColor" stroke="none"/><circle cx="27" cy="22" r="1.6" fill="currentColor" stroke="none"/></svg>
                </span>
                <h3>How can I help?</h3>
                <p>Try the composer or pick a skill. This demo uses example settings and keeps messages on this page.</p>
              </div>
              <p class="demo-chat-status" role="status"></p>
            </div>
            <form class="chat-composer">
              <div class="chat-composer-field">
                <textarea aria-label="Message" class="chat-composer-input" placeholder="Ask CataBull or choose a skill…" rows="3"></textarea>
                <div class="chat-composer-footer">
                  <div class="chat-pickers">
                    <label>Agent<select id="agent-select">
                      <option>Claude</option><option>OpenCode</option><option>Codex</option>
                    </select></label>
                    <label>Model<select id="chat-model">
                      <option>Default</option><option>Example model</option>
                    </select></label>
                  </div>
                  <div class="chat-composer-actions">
                    <button type="button" class="btn btn-ghost btn-sm" id="chat-skills" aria-expanded="false" aria-controls="chat-command-suggestions">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5 14.7 9l6.8 3-6.8 2.7L12 21.5l-2.7-6.8L2.5 12l6.8-3z"/></svg>
                      Skills
                    </button>
                    <button type="submit" class="btn btn-primary btn-sm" id="chat-composer-send">Send</button>
                  </div>
                </div>
              </div>
              <div class="chat-command-suggestions" id="chat-command-suggestions" hidden>
                <div class="chat-command-header">Demo skills</div>
                <div class="chat-command-list">
                  <button class="chat-command-item" type="button" data-prompt="Evaluate a role">Evaluate a role</button>
                  <button class="chat-command-item" type="button" data-prompt="Tailor my CV">Tailor my CV</button>
                  <button class="chat-command-item" type="button" data-prompt="Prepare for an interview">Prepare for an interview</button>
                </div>
              </div>
            </form>
          </div>
        </div>
      </div>
    `;
    shell.appendChild(aside);

    const narrow = window.matchMedia('(max-width: 1180px)');
    const main = shell.querySelector('main');
    const close = aside.querySelector('#chat-close');
    const form = aside.querySelector('form');
    const message = aside.querySelector('textarea');
    const status = aside.querySelector('[role="status"]');
    const skillsButton = aside.querySelector('#chat-skills');
    const skills = aside.querySelector('#chat-command-suggestions');
    const sessionsButton = aside.querySelector('#chat-session-btn');
    const sessions = aside.querySelector('#chat-session-menu');

    function showPopup(button, popup, open) {
      popup.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    }

    function showRail(open) {
      aside.classList.toggle('is-open', open);
      shell.classList.toggle('rail-hidden', !open);
      toggle.classList.toggle('active', open);
      toggle.setAttribute('aria-expanded', String(open));
      aside.hidden = !open;
      main.inert = narrow.matches && open;
      if (!open) {
        showPopup(skillsButton, skills, false);
        showPopup(sessionsButton, sessions, false);
      }
    }

    function closeRail() {
      showRail(false);
      toggle.focus();
    }

    showRail(!narrow.matches);
    narrow.addEventListener('change', () => {
      if (narrow.matches && aside.contains(document.activeElement)) closeRail();
      else showRail(!narrow.matches);
    });
    toggle.addEventListener('click', () => {
      if (aside.hidden) {
        showRail(true);
        if (narrow.matches) close.focus({ preventScroll: true });
      } else closeRail();
    });
    close.addEventListener('click', closeRail);

    sessionsButton.addEventListener('click', () => {
      showPopup(skillsButton, skills, false);
      showPopup(sessionsButton, sessions, sessions.hidden);
    });
    skillsButton.addEventListener('click', () => {
      showPopup(sessionsButton, sessions, false);
      showPopup(skillsButton, skills, skills.hidden);
    });

    skills.addEventListener('click', (event) => {
      const skill = event.target.closest('[data-prompt]');
      if (!skill) return;
      message.value = skill.dataset.prompt;
      showPopup(skillsButton, skills, false);
      message.focus();
    });
    aside.querySelector('#chat-new-btn').addEventListener('click', () => {
      form.reset();
      showPopup(sessionsButton, sessions, false);
      showPopup(skillsButton, skills, false);
      status.textContent = 'Demo chat reset.';
      message.focus();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!message.value.trim()) return;
      showPopup(skillsButton, skills, false);
      showPopup(sessionsButton, sessions, false);
      message.value = '';
      status.textContent = 'Demo message preview. Sending is available in the installed app.';
    });
    message.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      form.requestSubmit();
    });
    aside.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!skills.hidden) {
        showPopup(skillsButton, skills, false);
        skillsButton.focus();
      } else if (!sessions.hidden) {
        showPopup(sessionsButton, sessions, false);
        sessionsButton.focus();
      } else closeRail();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    render();
  }
})();
