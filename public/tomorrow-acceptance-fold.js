
(function () {
  var acceptanceTitle = /^(?:P1去重任务-|P1否定测试事实-|交叉验证D：|REV-D 写后读任务|全链路复审-任务|双反馈形状探针|接缝1(?:测试任务|二次验证任务))/;
  function foldAcceptanceRecords(host) {
    var group = host.querySelector(':scope > .ui-acceptance-records');
    var rows = Array.from(host.children).filter(function (row) {
      if (row === group) return false;
      var title = row.querySelector('h3, .title, .task-title, .t');
      var text = title ? title.textContent.trim() : row.textContent.trim();
      return acceptanceTitle.test(text);
    });
    if (!rows.length) return;
    if (!group) {
      group = document.createElement('details');
      group.className = 'ui-acceptance-records';
      group.innerHTML = '<summary></summary><p>这些记录按明确的验收命名归组，仍计入总数。展开后可查看和操作。</p>';
      host.appendChild(group);
    }
    rows.forEach(function (row) { group.appendChild(row); });
    group.querySelector('summary').textContent = '验收记录（' + (group.children.length - 2) + ' 条）';
  }
  ['todayCards', 'taskList', 'factList', 'silenceList'].forEach(function (id) {
    var host = document.getElementById(id);
    if (!host) return;
    var queued = false;
    new MutationObserver(function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () {
        queued = false;
        if (id === 'silenceList') {
          var parents = new Set(Array.from(host.querySelectorAll('.silence-item')).filter(function (row) { return !row.closest('.ui-acceptance-records'); }).map(function (row) { return row.parentElement; }));
          parents.forEach(foldAcceptanceRecords);
        } else foldAcceptanceRecords(host);
      });
    }).observe(host, { childList: true, subtree: id === 'silenceList' });
    foldAcceptanceRecords(host);
  });
})();
