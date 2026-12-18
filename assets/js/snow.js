/* ==========================================================================
   snow.js  (YILBASI-BASLA)
   Yılbaşı kar efekti. Yalnızca <html> üzerinde "theme-newyear" sınıfı varken çalışır (giriş sonrası eklenir).
   Tek canvas, az tanecik, yavaş düşüş. Taneler altı kollu, küçük dallı kar tanesi şeklinde çizilir. Sekme gizliyken durur; "hareketi azalt" açıksa hiç başlamaz.
   Renk temaya uyar: koyu temada beyaz, diğerlerinde tema rengi (--color-primary) düşük opaklıkla.
   Sınıf kalkarsa canvas kaldırılır. Dokunmayı engellemez (pointer-events: none).
========================================================================== */
(function (global) {
    "use strict";

    var doc = global.document;
    var root = doc.documentElement;
    var CLS = "theme-newyear";
    var mq = global.matchMedia ? global.matchMedia("(prefers-reduced-motion: reduce)") : null;
    var cv = null;
    var ctx = null;
    var flakes = [];
    var raf = 0;
    var last = 0;
    var w = 0;
    var h = 0;
    var tint = { rgb: "120,150,190", a: 0.5 };

    function active() {
        return root.classList.contains(CLS) && !(mq && mq.matches) && !doc.hidden;
    }

    function readTint() {
        if (root.getAttribute("data-theme") === "dark") {
            tint = { rgb: "255,255,255", a: 0.7 };
            return;
        }
        var hex = global.getComputedStyle(root).getPropertyValue("--color-primary").trim();
        var m = /^#([0-9a-f]{6})$/i.exec(hex);
        if (m) {
            var n = parseInt(m[1], 16);
            tint = { rgb: ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255), a: 0.45 };
        } else {
            tint = { rgb: "120,150,190", a: 0.5 };
        }
    }

    function flake(anywhere) {
        return {
            x: Math.random() * w,
            y: anywhere ? Math.random() * h : -6,
            r: 1 + Math.random() * 2,
            s: 0.25 + Math.random() * 0.45,
            p: Math.random() * 6.28,
            o: 0.5 + Math.random() * 0.5,
            a: Math.random() * 6.2832,
            v: (Math.random() - 0.5) * 0.012,
        };
    }

    function size() {
        if (!cv) {
            return;
        }
        var dpr = Math.min(global.devicePixelRatio || 1, 2);
        w = global.innerWidth;
        h = global.innerHeight;
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        var count = w <= 880 ? 18 : 30;
        while (flakes.length < count) {
            flakes.push(flake(true));
        }
        flakes.length = count;
    }

    function drawFlake(x, y, r, a) {
        var L = r * 2;
        var b = L * 0.4;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);
        ctx.lineWidth = 0.6 + r * 0.25;
        ctx.beginPath();
        for (var k = 0; k < 6; k++) {
            ctx.moveTo(0, 0);
            ctx.lineTo(L, 0);
            ctx.moveTo(L * 0.55, 0);
            ctx.lineTo(L * 0.55 + b * 0.5, b * 0.87);
            ctx.moveTo(L * 0.55, 0);
            ctx.lineTo(L * 0.55 + b * 0.5, -b * 0.87);
            ctx.rotate(1.0472);
        }
        ctx.stroke();
        ctx.restore();
    }

    function tick(t) {
        var dt = last ? Math.min(t - last, 50) : 16;
        last = t;
        ctx.clearRect(0, 0, w, h);
        ctx.strokeStyle = "rgb(" + tint.rgb + ")";
        ctx.lineCap = "round";
        for (var i = 0; i < flakes.length; i++) {
            var f = flakes[i];
            f.y += f.s * (0.6 + f.r * 0.2) * (dt / 16);
            f.p += 0.01 * (dt / 16);
            f.a += f.v * (dt / 16);
            if (f.y > h + 6) {
                flakes[i] = f = flake(false);
            }
            ctx.globalAlpha = tint.a * f.o;
            drawFlake(f.x + Math.sin(f.p) * 12, f.y, f.r, f.a);
        }
        raf = global.requestAnimationFrame(tick);
    }

    function stop() {
        if (raf) {
            global.cancelAnimationFrame(raf);
            raf = 0;
        }
        if (cv && !root.classList.contains(CLS)) {
            cv.remove();
            cv = null;
            ctx = null;
            flakes = [];
        }
    }

    function start() {
        if (raf) {
            return;
        }
        if (!cv) {
            cv = doc.createElement("canvas");
            cv.className = "ny-snow";
            cv.setAttribute("aria-hidden", "true");
            doc.body.appendChild(cv);
            ctx = cv.getContext("2d");
            size();
        }
        readTint();
        last = 0;
        raf = global.requestAnimationFrame(tick);
    }

    function update() {
        if (active()) {
            start();
        } else {
            stop();
        }
    }

    doc.addEventListener("visibilitychange", update);
    global.addEventListener("resize", size);
    if (mq && mq.addEventListener) {
        mq.addEventListener("change", update);
    }
    new global.MutationObserver(function () {
        readTint();
        update();
    }).observe(root, { attributes: true, attributeFilter: ["class", "data-theme"] });
    update();
})(window);
/* YILBASI-BITIS */
