(function () {
  const STYLE_ID = 'button-spinner-styles';

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .btn-spinner {
        display: inline-block;
        width: 0.9em;
        height: 0.9em;
        border: 2px solid currentColor;
        border-top-color: transparent;
        border-radius: 50%;
        animation: btn-spin 0.7s linear infinite;
        vertical-align: -0.15em;
        margin-right: 0.45em;
        flex-shrink: 0;
      }
      @keyframes btn-spin {
        to { transform: rotate(360deg); }
      }
    `;
    document.head.appendChild(style);
  }

  window.setButtonLoading = function setButtonLoading(button, isLoading, { restoreDisabled = true } = {}) {
    if (!button) return;
    if (isLoading) {
      ensureStyles();
      if (!button.classList.contains('is-loading')) {
        button.dataset.wasDisabled = button.disabled ? '1' : '0';
      }
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.classList.add('is-loading');
      if (!button.querySelector('.btn-spinner')) {
        const spinner = document.createElement('span');
        spinner.className = 'btn-spinner';
        spinner.setAttribute('aria-hidden', 'true');
        button.prepend(spinner);
      }
    } else {
      const spinner = button.querySelector('.btn-spinner');
      if (spinner) spinner.remove();
      button.classList.remove('is-loading');
      button.removeAttribute('aria-busy');
      if (restoreDisabled && 'wasDisabled' in button.dataset) {
        button.disabled = button.dataset.wasDisabled === '1';
      }
      delete button.dataset.wasDisabled;
    }
  };

  window.withButtonSpinner = async function withButtonSpinner(button, fn, options = {}) {
    window.setButtonLoading(button, true, options);
    try {
      return await fn();
    } finally {
      window.setButtonLoading(button, false, options);
    }
  };
})();
