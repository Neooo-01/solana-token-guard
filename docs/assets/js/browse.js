/* browse.js: filters the token table as you type. */
(function () {
  "use strict";
  var q = document.getElementById("q");
  if (!q) return;
  var rows = [].slice.call(document.querySelectorAll("#rows tr[data-q]"));
  var none = document.getElementById("none");
  q.addEventListener("input", function () {
    var v = q.value.trim().toLowerCase();
    var shown = 0;
    rows.forEach(function (r) {
      var ok = !v || r.getAttribute("data-q").indexOf(v) > -1;
      r.hidden = !ok;
      if (ok) shown++;
    });
    none.hidden = shown > 0;
  });
})();
