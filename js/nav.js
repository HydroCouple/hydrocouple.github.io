// Top bar menus. They open and close without this script; it adds closing
// on Escape and on a click anywhere outside the menu.
(function () {
  var menus = document.querySelectorAll('.nav-menu');
  document.addEventListener('click', function (event) {
    var inside = event.target.closest('.nav-menu');
    menus.forEach(function (menu) { if (menu !== inside) menu.removeAttribute('open'); });
  });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    var open = document.querySelector('.nav-menu[open]');
    if (!open) return;
    open.removeAttribute('open');
    open.querySelector('summary').focus();
  });
})();
