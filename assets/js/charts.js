/* ==========================================================================
   charts.js
   Harici kütüphane kullanmadan yerel SVG grafikleri (çizgi ve sütun).
   Renkler ve yazı stilleri CSS tarafında (.chart bloğu) yönetilir.
========================================================================== */
(function (global) {
    "use strict";

    var U = global.DiyetistanUtil;
    // Kartların gerçek genişliğine yakın boyutlar: yazılar okunur kalır.
    var SIZES = { wide: [640, 280, 48], medium: [470, 250, 46], small: [300, 220, 42] };
    var WIDTH, HEIGHT, PAD, PLOT_W, PLOT_H;

    function setSize(name, container) {
        var s = SIZES[name] || SIZES.medium;
        var w = s[0];
        var padLeft = s[2];
        // Kapsayıcı preset genişlikten darsa (mobil) viewBox'ı gerçek piksel genişliğine eşitle:
        // böylece SVG küçültülmez, yazılar 1:1 okunur kalır. Masaüstü (geniş kapsayıcı) aynen eskisi gibi.
        var cw = container && container.clientWidth;
        if (cw && cw < w) {
            w = Math.max(240, Math.round(cw));
            padLeft = Math.min(padLeft, 40);
        }
        WIDTH = w;
        HEIGHT = s[1];
        PAD = { left: padLeft, right: w < 400 ? 14 : 22, top: 14, bottom: 28 };
        PLOT_W = WIDTH - PAD.left - PAD.right;
        PLOT_H = HEIGHT - PAD.top - PAD.bottom;
    }

    var esc = U.esc;

    function empty(message) {
        return '<div class="empty-state"><p class="empty-state-title">' + esc(message) + "</p></div>";
    }

    function niceStep(raw) {
        var p = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
        var f = raw / p;
        var n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
        return n * p;
    }

    function niceTicks(min, max, count) {
        if (min === max) {
            min -= 1;
            max += 1;
        }
        var step = niceStep((max - min) / count);
        var start = Math.floor(min / step) * step;
        var end = Math.ceil(max / step) * step;
        var ticks = [];
        for (var v = start; v <= end + step / 2; v += step) {
            ticks.push(Number(v.toFixed(6)));
        }
        return ticks;
    }

    function tickLabel(v) {
        return U.formatNumber(v, 2);
    }

    // Tarayıcının sabit <title> tooltip'i yerine, kapsayıcı üzerine HTML tooltip katmanı çizilir.
    // Katman CSS :hover ile açılır; konumlar viewBox oranına göre yüzde olarak yazılır.
    // box: { x, y, w, h } (viewBox birimi), tip: { title, rows: [{ color, name, value }], edge }
    function tipHtml(box, tip) {
        var center = ((box.x + box.w / 2) / WIDTH) * 100;
        var side = center < 20 ? " chart-hit-tip--start" : center > 80 ? " chart-hit-tip--end" : "";
        var rows = tip.rows
            .map(function (r) {
                return (
                    '<span class="chart-hit-tip-row"><span class="chart-hit-tip-dot" style="background:' +
                    r.color +
                    '"></span>' +
                    (r.name ? '<span class="chart-hit-tip-name">' + esc(r.name) + "</span>" : "") +
                    '<span class="chart-hit-tip-value">' +
                    esc(r.value) +
                    "</span></span>"
                );
            })
            .join("");
        return (
            '<span class="chart-hit" style="left:' +
            ((box.x / WIDTH) * 100).toFixed(2) +
            "%;top:" +
            ((box.y / HEIGHT) * 100).toFixed(2) +
            "%;width:" +
            ((box.w / WIDTH) * 100).toFixed(2) +
            "%;height:" +
            ((box.h / HEIGHT) * 100).toFixed(2) +
            '%"><span class="chart-hit-tip' +
            side +
            '" style="' +
            tip.edge +
            '"><span class="chart-hit-tip-title">' +
            esc(tip.title) +
            "</span>" +
            rows +
            "</span></span>"
        );
    }

    function frame(innerHtml) {
        return (
            '<svg class="chart-svg" viewBox="0 0 ' +
            WIDTH +
            " " +
            HEIGHT +
            '" role="img" xmlns="http://www.w3.org/2000/svg">' +
            innerHtml +
            "</svg>"
        );
    }

    function gridAndAxis(yTicks, yToPx) {
        var out = "";
        yTicks.forEach(function (t) {
            var y = yToPx(t);
            out +=
                '<line class="chart-svg-grid" x1="' +
                PAD.left +
                '" x2="' +
                (WIDTH - PAD.right) +
                '" y1="' +
                y.toFixed(1) +
                '" y2="' +
                y.toFixed(1) +
                '"/>';
            out +=
                '<text class="chart-svg-label" x="' +
                (PAD.left - 8) +
                '" y="' +
                (y + 4).toFixed(1) +
                '" text-anchor="end">' +
                esc(tickLabel(t)) +
                "</text>";
        });
        return out;
    }

    // Gün etiketleri: sığdığı sürece her gün yazılır; sıkışırsa aralık açılır ve son gün yine eklenir.
    function xLabels(x0, x1, xToPx, fmt) {
        var gap = 44;
        var step = Math.max(1, Math.ceil(gap / (PLOT_W / (x1 - x0))));
        var days = [];
        for (var v = x0; v <= x1; v += step) {
            days.push(v);
        }
        var last = days[days.length - 1];
        if (last !== x1 && ((x1 - last) * PLOT_W) / (x1 - x0) >= gap) {
            days.push(x1);
        }
        var out = "";
        days.forEach(function (v) {
            out +=
                '<text class="chart-svg-label" x="' +
                xToPx(v).toFixed(1) +
                '" y="' +
                (HEIGHT - 8) +
                '" text-anchor="middle">' +
                esc(fmt(v)) +
                "</text>";
        });
        return out;
    }

    function dayLabel(index) {
        return U.formatDate(U.addDays("2000-01-01", index), "day");
    }

    function refLines(refs, yToPx) {
        var out = "";
        (refs || []).forEach(function (r) {
            var y = yToPx(r.y);
            out +=
                '<line class="chart-svg-reference" style="stroke:' +
                r.color +
                '" x1="' +
                PAD.left +
                '" x2="' +
                (WIDTH - PAD.right) +
                '" y1="' +
                y.toFixed(1) +
                '" y2="' +
                y.toFixed(1) +
                '"/>';
            if (r.label) {
                out +=
                    '<text class="chart-svg-reference-label" style="fill:' +
                    r.color +
                    '" x="' +
                    (WIDTH - PAD.right - 4) +
                    '" y="' +
                    (y - 5).toFixed(1) +
                    '" text-anchor="end">' +
                    esc(r.label) +
                    "</text>";
            }
        });
        return out;
    }

    /* opts: { series:[{name,color,points:[{date,y}]}], refLines:[{y,label,color}], xDomain:[startDate,endDate],
               format:fn(y), emptyText } */
    function line(container, opts) {
        setSize(opts.size, container);
        var series = opts.series.filter(function (s) {
            return s.points.length;
        });
        if (!series.length) {
            container.innerHTML = empty(opts.emptyText || "Gösterilecek veri yok.");
            return;
        }
        var fmt =
            opts.format ||
            function (v) {
                return U.formatNumber(v, 1);
            };

        var xs = [],
            ys = [];
        series.forEach(function (s) {
            s.points.forEach(function (p) {
                xs.push(U.dayIndex(p.date));
                ys.push(p.y);
            });
        });
        (opts.refLines || []).forEach(function (r) {
            ys.push(r.y);
        });

        var x0, x1;
        if (opts.xDomain) {
            x0 = U.dayIndex(opts.xDomain[0]);
            x1 = U.dayIndex(opts.xDomain[1]);
        } else {
            x0 = Math.min.apply(null, xs);
            x1 = Math.max.apply(null, xs);
        }
        if (x1 - x0 < 6) {
            var mid = (x0 + x1) / 2;
            x0 = Math.floor(mid - 3);
            x1 = Math.ceil(mid + 3);
        }

        var yMin = Math.min.apply(null, ys),
            yMax = Math.max.apply(null, ys);
        var pad = (yMax - yMin) * 0.12 || 1;
        var yTicks = niceTicks(yMin - pad, yMax + pad, 4);
        var ya = yTicks[0],
            yb = yTicks[yTicks.length - 1];

        function xToPx(x) {
            return PAD.left + ((x - x0) / (x1 - x0)) * PLOT_W;
        }
        function yToPx(y) {
            return PAD.top + (1 - (y - ya) / (yb - ya)) * PLOT_H;
        }

        var html = gridAndAxis(yTicks, yToPx) + xLabels(x0, x1, xToPx, dayLabel) + refLines(opts.refLines, yToPx);
        var tips = "";

        var drawn = series.map(function (s) {
            return s.points.map(function (p) {
                return { x: xToPx(U.dayIndex(p.date)), y: yToPx(p.y), p: p };
            });
        });
        // Aynı noktada üst üste binen seriler gizlenmesin diye: noktalar halka halka çizilir,
        // sonraki serinin çizgisi kesikli olur ve tooltip tek kutuda birleşir.
        var groups = {};
        drawn.forEach(function (coords, si) {
            coords.forEach(function (c) {
                c.key = c.x.toFixed(1) + "|" + c.y.toFixed(1);
                (groups[c.key] = groups[c.key] || []).push(si);
            });
        });
        var tipGroups = {};

        series.forEach(function (s, si) {
            var coords = drawn[si];
            var overlaps = coords.some(function (c) {
                return groups[c.key][0] !== si;
            });
            if (coords.length > 1) {
                var d = coords
                    .map(function (c, i) {
                        return (i ? "L" : "M") + c.x.toFixed(1) + " " + c.y.toFixed(1);
                    })
                    .join(" ");
                html +=
                    '<path class="chart-svg-line' +
                    (overlaps ? " chart-svg-line--dashed" : "") +
                    '" style="stroke:' +
                    s.color +
                    '" d="' +
                    d +
                    '"/>';
            }
            var r = coords.length > 70 ? 2 : 3.5;
            coords.forEach(function (c, i) {
                var isLast = i === coords.length - 1;
                var stack = groups[c.key];
                var ring = (stack.length - 1 - stack.indexOf(si)) * 2.5;
                html +=
                    '<circle class="chart-svg-point" style="fill:' +
                    s.color +
                    '" cx="' +
                    c.x.toFixed(1) +
                    '" cy="' +
                    c.y.toFixed(1) +
                    '" r="' +
                    ((isLast ? r + 1.5 : r) + ring) +
                    '"/>';
                if (!tipGroups[c.key]) {
                    tipGroups[c.key] = { c: c, size: coords.length > 70 ? 12 : 18, rows: [] };
                }
                tipGroups[c.key].rows.push({ color: s.color, name: s.name, value: fmt(c.p.y) });
            });
        });
        Object.keys(tipGroups).forEach(function (key) {
            var g = tipGroups[key];
            tips += tipHtml(
                { x: g.c.x - g.size / 2, y: g.c.y - g.size / 2, w: g.size, h: g.size },
                {
                    title: U.formatDate(g.c.p.date, "full"),
                    rows: g.rows,
                    edge: g.c.y < PAD.top + 80 ? "top:100%" : "bottom:100%",
                },
            );
        });
        container.innerHTML = frame(html) + tips;
    }

    /* opts: { items:[{date,value}], goal, goalLabel, color, warnColor, isWarn(value, item), format, emptyText }
       isWarn verilmezse hedefi aşan çubuklar uyarı rengiyle çizilir. */
    function bars(container, opts) {
        setSize(opts.size, container);
        var items = opts.items;
        if (!items.length) {
            container.innerHTML = empty(opts.emptyText || "Gösterilecek veri yok.");
            return;
        }
        var fmt =
            opts.format ||
            function (v) {
                return U.formatNumber(v, 0);
            };
        var values = items.map(function (i) {
            return i.value;
        });
        var yMax = Math.max.apply(null, values.concat(opts.goal ? [opts.goal] : [])) * 1.1;
        var yTicks = niceTicks(0, yMax, 4);
        var yb = yTicks[yTicks.length - 1];
        function yToPx(y) {
            return PAD.top + (1 - y / yb) * PLOT_H;
        }

        var slot = PLOT_W / items.length;
        var barW = Math.max(2, Math.min(28, slot * 0.7));
        var html = gridAndAxis(yTicks, yToPx);
        var tips = "";
        var every = Math.max(1, Math.ceil(items.length / (WIDTH < 400 ? 4 : 7)));
        items.forEach(function (it, i) {
            var x = PAD.left + slot * i + (slot - barW) / 2;
            var y = yToPx(it.value);
            var warn = opts.isWarn ? opts.isWarn(it.value, it) : !!opts.goal && it.value > opts.goal;
            var color = opts.warnColor && warn ? opts.warnColor : opts.color;
            html +=
                '<rect class="chart-svg-bar" style="fill:' +
                color +
                '" x="' +
                x.toFixed(1) +
                '" y="' +
                y.toFixed(1) +
                '" width="' +
                barW.toFixed(1) +
                '" height="' +
                Math.max(0, PAD.top + PLOT_H - y).toFixed(1) +
                '" rx="2"/>';
            var barTop = y - PAD.top;
            tips += tipHtml(
                { x: PAD.left + slot * i, y: PAD.top, w: slot, h: PLOT_H },
                {
                    title: U.formatDate(it.date, "full"),
                    rows: [{ color: color, value: fmt(it.value) }],
                    edge: "bottom:" + (((PLOT_H - barTop) / PLOT_H) * 100).toFixed(2) + "%",
                },
            );
            if (i % every === 0) {
                html +=
                    '<text class="chart-svg-label" x="' +
                    (x + barW / 2).toFixed(1) +
                    '" y="' +
                    (HEIGHT - 8) +
                    '" text-anchor="middle">' +
                    esc(U.formatDate(it.date, "day")) +
                    "</text>";
            }
        });
        if (opts.goal) {
            html += refLines([{ y: opts.goal, label: opts.goalLabel, color: "var(--color-text-muted)" }], yToPx);
        }
        container.innerHTML = frame(html) + tips;
    }

    // Genişlik değişince (döndürme, pencere boyutu, gizli sayfa görünür olunca) grafiği yeniden çizer.
    function responsive(draw) {
        return function (container, opts) {
            draw(container, opts);
            container._chartDraw = function () {
                draw(container, opts);
            };
            container._chartWidth = container.clientWidth;
            if (!container._chartObserver && global.ResizeObserver) {
                container._chartObserver = new ResizeObserver(function () {
                    var w = Math.round(container.clientWidth);
                    if (w && w !== container._chartWidth && container._chartDraw) {
                        container._chartWidth = w;
                        container._chartDraw();
                    }
                });
                container._chartObserver.observe(container);
            }
        };
    }

    global.DiyetistanCharts = { line: responsive(line), bars: responsive(bars), empty: empty };
})(window);
