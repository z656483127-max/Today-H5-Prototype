
(function () {
  var sidebar = document.querySelector('[aria-label="桌面导航"] nav');
  if (sidebar) {
    var buttons = {};
    sidebar.querySelectorAll('[data-nav]').forEach(function (button) { buttons[button.getAttribute('data-nav')] = button; });
    // Move the actual buttons, retaining their existing listeners and destinations.
    Array.from(sidebar.children).forEach(function (child) { if (child.tagName === 'P') child.remove(); });
    ['today', 'tasks', 'memory'].forEach(function (key) { if (buttons[key]) sidebar.appendChild(buttons[key]); });
    var discovery = document.createElement('details');
    discovery.className = 'sb-discovery';
    discovery.innerHTML = '<summary>发现与资料</summary>';
    ['activity', 'insight', 'relations', 'ideas', 'library'].forEach(function (key) {
      if (buttons[key]) discovery.appendChild(buttons[key]);
    });
    sidebar.appendChild(discovery);
    if (buttons.mine) sidebar.appendChild(buttons.mine);
    var appearance = document.getElementById('sbAppearance');
    if (appearance) sidebar.appendChild(appearance);
    ['system', 'guardian'].forEach(function (key) { if (buttons[key]) sidebar.appendChild(buttons[key]); });
  }
  var cards = document.getElementById('todayCards');
  var ask = document.getElementById('askHost');
  if (cards && ask) cards.after(ask);
  var memory = document.querySelector('#page-today [aria-label="记忆摘要"]');
  if (memory && ask) ask.after(memory);
})();
