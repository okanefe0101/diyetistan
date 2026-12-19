/* ==========================================================================
   pdf.js
   Kullanıcı raporu PDF'i. Yalnızca çizim yapar: app.js'in hazırladığı düz veri
   nesnesini (payload) alır, tarayıcıda PDF üretir; sunucuya hiçbir şey göndermez.
   Gerekenler: assets/vendor/jspdf.umd.min.js ve assets/vendor/pdf-fonts.js (tıklanınca yüklenir).
========================================================================== */
(function (global) {
    "use strict";

    var GREEN = [23, 155, 98],
        GREEN_DARK = [14, 110, 70],
        INK = [31, 41, 55],
        MUTED = [107, 114, 128],
        SOFT = [243, 248, 245],
        LINE = [222, 229, 225],
        WARN = [224, 138, 0],
        BLUE = [66, 133, 197],
        AMBER = [233, 162, 59],
        RED = [220, 92, 92],
        W = 210,
        H = 297,
        M = 14;

    function num(v, d) {
        if (v === null || v === undefined || isNaN(v)) {
            return "—";
        }
        return Number(v).toLocaleString("tr-TR", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
    }
    function dayMs(s) {
        var p = String(s).split("-");
        return Date.UTC(+p[0], +p[1] - 1, +p[2]);
    }
    function dm(s) {
        var p = String(s).split("-");
        return +p[2] + "." + p[1];
    }

    function build(P, logoDataUrl) {
        var jsPDF = global.jspdf.jsPDF;
        var doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
        var F = global.DiyetistanPdfFonts;
        doc.addFileToVFS("J-Regular.ttf", F.regular);
        doc.addFont("J-Regular.ttf", "Jakarta", "normal");
        doc.addFileToVFS("J-Bold.ttf", F.bold);
        doc.addFont("J-Bold.ttf", "Jakarta", "bold");

        function font(bold, size, color) {
            doc.setFont("Jakarta", bold ? "bold" : "normal");
            doc.setFontSize(size);
            doc.setTextColor.apply(doc, color || INK);
        }
        function fill(c) {
            doc.setFillColor.apply(doc, c);
        }
        function stroke(c, w) {
            doc.setDrawColor.apply(doc, c);
            doc.setLineWidth(w || 0.2);
        }

        /* ---------- Başlık bandı ---------- */
        fill(GREEN);
        doc.rect(0, 0, W, 38, "F");
        fill(GREEN_DARK);
        doc.rect(0, 38, W, 1.2, "F");
        if (logoDataUrl) {
            try {
                doc.addImage(logoDataUrl, "PNG", M, 8, 20, 20);
            } catch (e) {
                /* logo olmadan da devam */
            }
        }
        var tx = logoDataUrl ? M + 25 : M;
        font(true, 22, [255, 255, 255]);
        doc.text("Diyetistan", tx, 18);
        font(false, 10.5, [226, 244, 235]);
        doc.text("Beslenme ve kilo raporu", tx, 25);
        font(true, 10.5, [255, 255, 255]);
        doc.text(P.rangeText, W - M, 16, { align: "right" });
        font(false, 8.5, [226, 244, 235]);
        doc.text("Hazırlanma: " + P.generated, W - M, 22, { align: "right" });
        if (P.name) {
            font(true, 10.5, [255, 255, 255]);
            doc.text(P.name, W - M, 29, { align: "right" });
        }

        var y = 48;

        /* ---------- Özet kartları ---------- */
        var cards = [
            { label: "Güncel kilo", value: P.curWeight === null ? "—" : num(P.curWeight, 1) + " kg", sub: "Hedef " + num(P.targetWeight, 1) + " kg" },
            {
                label: P.weightChangeLabel,
                value: P.weightChange === null ? "—" : (P.weightChange > 0 ? "+" : "") + num(P.weightChange, 1) + " kg",
                sub: "Başlangıç " + num(P.startWeight, 1) + " kg",
            },
            { label: "Ort. günlük kalori", value: P.avgCal === null ? "—" : num(P.avgCal) + " kcal", sub: P.calGoal ? "Hedef " + num(P.calGoal) + " kcal" : "" },
            { label: "Ort. günlük su", value: P.avgWater === null ? "—" : num(P.avgWater / 1000, 1) + " L", sub: P.waterGoalMl ? "Hedef " + num(P.waterGoalMl / 1000, 1) + " L" : "" },
        ];
        var cw = (W - 2 * M - 3 * 4) / 4;
        cards.forEach(function (c, i) {
            var x = M + i * (cw + 4);
            fill(SOFT);
            stroke(LINE, 0.25);
            doc.roundedRect(x, y, cw, 24, 2.5, 2.5, "FD");
            fill(GREEN);
            doc.roundedRect(x, y, 1.6, 24, 0.8, 0.8, "F");
            font(false, 7.5, MUTED);
            doc.text(c.label, x + 5, y + 6.5);
            font(true, 13, INK);
            doc.text(c.value, x + 5, y + 14.5);
            font(false, 7.5, MUTED);
            doc.text(c.sub, x + 5, y + 20);
        });
        y += 32;

        font(false, 8.5, MUTED);
        var info = P.loggedDays + " günde kayıt var  •  " + P.mealCount + " öğün, " + P.snackCount + " ara öğün kaydedildi";
        doc.text(info, M, y);
        y += 8;

        /* ---------- Bölüm başlığı ---------- */
        function section(title) {
            font(true, 12, INK);
            doc.text(title, M, y);
            fill(GREEN);
            doc.rect(M, y + 1.8, 10, 0.9, "F");
            y += 7;
        }
        function empty(msg) {
            font(false, 9, MUTED);
            doc.text(msg, M, y + 5);
            y += 14;
        }

        /* ---------- Grafik çerçevesi: eksenler, ızgara ---------- */
        function frame(x, w, h, minV, maxV, ticks, fmt) {
            stroke(LINE, 0.2);
            font(false, 7, MUTED);
            for (var i = 0; i <= ticks; i++) {
                var v = minV + ((maxV - minV) * i) / ticks;
                var yy = y + h - (h * i) / ticks;
                doc.line(x, yy, x + w, yy);
                doc.text(fmt(v), x - 2, yy + 1, { align: "right" });
            }
        }
        function xLabels(x, w, h, r0, r1) {
            font(false, 7, MUTED);
            var n = 5;
            for (var i = 0; i < n; i++) {
                var t = r0 + ((r1 - r0) * i) / (n - 1);
                var d = new Date(t);
                var lab = d.getUTCDate() + "." + String(d.getUTCMonth() + 1).padStart(2, "0");
                doc.text(lab, x + (w * i) / (n - 1), y + h + 5, { align: i === 0 ? "left" : i === n - 1 ? "right" : "center" });
            }
        }

        /* ---------- Kilo çizgi grafiği ---------- */
        function lineChart(points, fmt, color) {
            var h = 36,
                x = M + 10,
                w = W - 2 * M - 10;
            var r0 = dayMs(P.rangeStart),
                r1 = dayMs(P.rangeEnd);
            if (r1 <= r0) {
                r1 = r0 + 86400000;
            }
            var ys = points.map(function (p) {
                return p.y;
            });
            var lo = Math.min.apply(null, ys),
                hi = Math.max.apply(null, ys);
            if (hi - lo < 1) {
                lo -= 0.5;
                hi += 0.5;
            }
            var pad = (hi - lo) * 0.15;
            lo -= pad;
            hi += pad;
            frame(x, w, h, lo, hi, 4, fmt);
            var px = function (d) {
                return x + (w * (dayMs(d) - r0)) / (r1 - r0);
            };
            var py = function (v) {
                return y + h - (h * (v - lo)) / (hi - lo);
            };
            stroke(color, 0.7);
            for (var i = 1; i < points.length; i++) {
                doc.line(px(points[i - 1].date), py(points[i - 1].y), px(points[i].date), py(points[i].y));
            }
            fill(color);
            points.forEach(function (p) {
                doc.circle(px(p.date), py(p.y), 0.9, "F");
            });
            xLabels(x, w, h, r0, r1);
            y += h + 12;
        }

        /* ---------- Sütun grafiği (kalori, su) ---------- */
        function barChart(items, goal, fmt, color, warnFn) {
            var h = 36,
                x = M + 12,
                w = W - 2 * M - 12;
            var r0 = dayMs(P.rangeStart),
                r1 = dayMs(P.rangeEnd);
            var days = Math.max(1, Math.round((r1 - r0) / 86400000) + 1);
            var mx = Math.max.apply(
                null,
                items
                    .map(function (i) {
                        return i.value;
                    })
                    .concat(goal ? [goal] : [1]),
            );
            // Eksen üst değerini yuvarlak bir sayıya çıkar (4 aralık).
            var raw = mx * 1.05,
                mag = Math.pow(10, Math.floor(Math.log(raw / 4) / Math.LN10)),
                stepN = [1, 2, 2.5, 5, 10].filter(function (k) {
                    return k * mag * 4 >= raw;
                })[0];
            mx = stepN * mag * 4;
            frame(x, w, h, 0, mx, 4, fmt);
            var slot = w / days,
                bw = Math.max(0.6, Math.min(slot * 0.7, 6));
            items.forEach(function (it) {
                var idx = Math.round((dayMs(it.date) - r0) / 86400000);
                var bh = (h * it.value) / mx;
                fill(warnFn && warnFn(it.value) ? WARN : color);
                doc.rect(x + idx * slot + (slot - bw) / 2, y + h - bh, bw, bh, "F");
            });
            if (goal) {
                var gy = y + h - (h * goal) / mx;
                stroke(MUTED, 0.3);
                doc.setLineDashPattern([1.5, 1.5], 0);
                doc.line(x, gy, x + w, gy);
                doc.setLineDashPattern([], 0);
                font(false, 7, MUTED);
                doc.text("Hedef " + fmt(goal), x + w, gy - 1, { align: "right" });
            }
            xLabels(x, w, h, r0, r1);
            y += h + 12;
        }

        function need(h) {
            if (y + h > H - 18) {
                doc.addPage();
                y = 18;
            }
        }

        /* ---------- Bölümler ---------- */
        section("Kilo");
        if (P.weights.length) {
            lineChart(P.weights, function (v) {
                return num(v, 1);
            }, GREEN);
        } else {
            empty("Bu aralıkta kilo kaydı yok.");
        }

        need(62);
        section("Kalori");
        if (P.calories.length) {
            barChart(
                P.calories,
                P.calGoal,
                function (v) {
                    return num(v);
                },
                GREEN,
                P.calWarn,
            );
        } else {
            empty("Bu aralıkta kalori kaydı yok.");
        }

        need(62);
        section("Su");
        if (P.water.length) {
            barChart(
                P.water,
                P.waterGoalMl,
                function (v) {
                    return num(v / 1000, 1) + " L";
                },
                BLUE,
                null,
            );
        } else {
            empty("Bu aralıkta su kaydı yok.");
        }

        /* ---------- Makro dağılımı ---------- */
        need(36);
        section("Makro dağılımı (günlük ortalama)");
        var m = P.macros;
        if (m) {
            var parts = [
                { n: "Protein", g: m.protein, c: GREEN },
                { n: "Karbonhidrat", g: m.carbs, c: AMBER },
                { n: "Yağ", g: m.fat, c: BLUE },
            ];
            var total = parts.reduce(function (a, p) {
                return a + p.g * (p.n === "Yağ" ? 9 : 4);
            }, 0);
            var bx = M,
                bw2 = W - 2 * M;
            parts.forEach(function (p) {
                var share = total ? (p.g * (p.n === "Yağ" ? 9 : 4)) / total : 0;
                p.share = share;
                fill(p.c);
                doc.rect(bx, y, bw2 * share, 6, "F");
                bx += bw2 * share;
            });
            y += 12;
            // Şeker karbonhidratın içindedir, çubukta ayrı dilim değildir; kendi rengiyle ayrıca gösterilir.
            parts.push({ n: "Şeker", g: m.sugar, c: RED, noShare: true });
            parts.forEach(function (p, i) {
                var lx = M + i * 46;
                fill(p.c);
                doc.circle(lx + 1.5, y - 1, 1.5, "F");
                font(true, 8.5, INK);
                doc.text(p.n, lx + 5, y);
                font(false, 8.5, MUTED);
                doc.text(num(p.g, 0) + " g" + (p.noShare ? "" : "  •  %" + num(p.share * 100, 0)), lx + 5, y + 4.5);
            });
            y += 14;
        } else {
            empty("Makro hesaplanabilen kayıt yok.");
        }

        /* ---------- Günlük döküm ---------- */
        if (P.rows.length) {
            need(40);
            section("Günlük döküm");
            var cx = [M, M + 28, W - M - 40, W - M - 18];
            var head = function () {
                fill(GREEN);
                doc.roundedRect(M, y, W - 2 * M, 7, 1.5, 1.5, "F");
                font(true, 8, [255, 255, 255]);
                doc.text("Tarih", cx[0] + 2, y + 4.8);
                doc.text("Öğünler", cx[1], y + 4.8);
                doc.text("Kalori", cx[2] + 18, y + 4.8, { align: "right" });
                doc.text("Su", cx[3] + 18, y + 4.8, { align: "right" });
                y += 9;
            };
            head();
            P.rows.forEach(function (r, i) {
                var lines = [];
                r.meals.forEach(function (ml) {
                    var t = ml.name + ": " + ml.text + (ml.cal !== null ? " (" + num(ml.cal) + " kcal)" : "");
                    font(false, 8);
                    doc.splitTextToSize(t, cx[2] - cx[1] - 4).forEach(function (l, k) {
                        lines.push({ t: l, first: k === 0 });
                    });
                });
                var rh = Math.max(7, lines.length * 3.9 + 3.5);
                if (y + rh > H - 18) {
                    doc.addPage();
                    y = 18;
                    head();
                }
                if (i % 2 === 0) {
                    fill(SOFT);
                    doc.rect(M, y - 1, W - 2 * M, rh, "F");
                }
                font(true, 8, INK);
                doc.text(r.dateLabel, cx[0] + 2, y + 3.2);
                lines.forEach(function (l, k) {
                    font(false, 8, INK);
                    doc.text(l.t, cx[1], y + 3.2 + k * 3.9);
                });
                font(true, 8, INK);
                doc.text(r.total === null ? "—" : num(r.total), cx[2] + 18, y + 3.2, { align: "right" });
                font(false, 8, INK);
                doc.text(r.water > 0 ? num(r.water / 1000, 2) + " L" : "—", cx[3] + 18, y + 3.2, { align: "right" });
                y += rh;
            });
        }

        /* ---------- Altbilgi ---------- */
        var pages = doc.getNumberOfPages();
        for (var p = 1; p <= pages; p++) {
            doc.setPage(p);
            stroke(LINE, 0.25);
            doc.line(M, H - 12, W - M, H - 12);
            font(false, 7.5, MUTED);
            doc.text("Diyetistan  •  Bu rapor yalnızca kendi girdiğin kayıtlara dayanır; tıbbi tavsiye değildir.", M, H - 7.5);
            doc.text("Sayfa " + p + " / " + pages, W - M, H - 7.5, { align: "right" });
        }
        return doc;
    }

    global.DiyetistanPdf = { build: build };
})(window);
