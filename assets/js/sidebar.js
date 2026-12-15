/* Mobil kenar çubuğu: dar ekranda soldan sağa açılıp kapanan çekmece.
   Masaüstünde (> 880px) hiçbir şey yapmaz; kenar çubuğu sabit kalır.
   Durum, ".app" öğesindeki "app--sidebar-open" sınıfıyla tutulur. */
(function () {
    "use strict";

    var OPEN_CLASS = "app--sidebar-open";
    var app = document.querySelector(".app");
    var toggle = document.querySelector("[data-sidebar-toggle]");
    var side = document.getElementById("app-sidebar");
    var main = document.querySelector(".app-main");
    if (!app || !toggle || !side) {
        return;
    }
    var mobile = window.matchMedia("(max-width: 880px)");

    function isOpen() {
        return app.classList.contains(OPEN_CLASS);
    }

    function setOpen(open, restoreFocus) {
        open = open && mobile.matches;
        if (open === isOpen()) {
            return;
        }
        app.classList.toggle(OPEN_CLASS, open);
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        toggle.setAttribute("aria-label", open ? "Menüyü kapat" : "Menüyü aç");
        if (main) {
            main.inert = open;
        }
        if (open) {
            var target = side.querySelector(".app-sidebar-nav-link--active") || side.querySelector(".app-sidebar-nav-link");
            if (target) {
                target.focus({ preventScroll: true });
            }
        } else if (restoreFocus) {
            toggle.focus({ preventScroll: true });
        }
    }

    toggle.addEventListener("click", function () {
        setOpen(!isOpen(), true);
    });

    document.addEventListener("click", function (e) {
        if (!isOpen()) {
            return;
        }
        if (e.target.closest("[data-sidebar-close]")) {
            setOpen(false, true);
        } else if (e.target.closest(".app-sidebar-nav-link")) {
            setOpen(false, false);
        }
    });

    document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && isOpen()) {
            setOpen(false, true);
        }
    });

    window.addEventListener("hashchange", function () {
        setOpen(false, false);
    });

    function onBreakpoint() {
        if (!mobile.matches) {
            setOpen(false, false);
        }
    }
    if (mobile.addEventListener) {
        mobile.addEventListener("change", onBreakpoint);
    } else {
        mobile.addListener(onBreakpoint);
    }

    window.DiyetistanSidebar = {
        open: function () {
            setOpen(true, false);
        },
        close: function () {
            setOpen(false, false);
        },
        toggle: function () {
            setOpen(!isOpen(), false);
        },
    };
})();
