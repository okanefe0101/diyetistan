/* ==========================================================================
   app.js
   Arayüz: sayfa geçişleri, formlar, render fonksiyonları ve olaylar.
   Veri işlemleri storage.js, grafikler charts.js içindedir.
========================================================================== */
(function () {
    "use strict";

    var U = window.DiyetistanUtil;
    var S = window.DiyetistanStore;
    var C = window.DiyetistanCalc;
    var Ch = window.DiyetistanCharts;
    var Fd = window.DiyetistanFoodDb || [];
    var SPEC = S.SPEC;

    var PAGES = {
        overview: "Genel Bakış",
        daily: "Günlük Kayıtlar",
        weight: "Kilo Takibi",
        reports: "Raporlar",
        friends: "Arkadaşlar",
        settings: "Ayarlar",
    };
    // Yönetim sayfası yalnızca admin kullanıcıda vardır; değilse #admin başlangıç sayfasına düşer.
    var IS_ADMIN = !!(window.DiyetistanSupabase && window.DiyetistanSupabase.isAdmin === true);
    if (IS_ADMIN) {
        PAGES.admin = "Yönetim";
    }

    var KINDS = {
        weight: {
            list: "weights",
            numeric: { weight: SPEC.weight },
            required: ["weight"],
            text: ["note"],
            anyOf: false,
            save: S.saveWeight,
        },
    };

    var ui = {
        page: "overview",
        date: U.today(),
        overviewRange: "1m",
        reportRange: "30d",
        customStart: U.addDays(U.today(), -29),
        customEnd: U.today(),
        edit: { weight: null, product: null },
        dirty: false,
        suppress: false,
        autosaveTimer: null,
        errorNotified: false,
        templateDraft: null,
        productFilter: { query: "", category: "" },
        // Mobilde kullanıcının elle açtığı boş öğün kartları (cardKey -> true); gün değişince sıfırlanır.
        expandedMealCards: {},
    };

    /* ----------------------------------------------------------------------
       Genel yardımcılar
    ---------------------------------------------------------------------- */
    // İkonlar: assets/icons/sprite.svg içindeki <symbol id="hi-..."> kayıtları.
    var ICON_SPRITE = "assets/icons/sprite.svg?v=3";
    function iconHtml(cls, id) {
        return '<svg class="' + (cls ? cls + " " : "") + 'icon" aria-hidden="true"><use href="' + ICON_SPRITE + "#" + id + '"></use></svg>';
    }
    // Var olan bir <svg class="... icon"> ikonunun sınıfını ve sembolünü değiştirir.
    function setIcon(svg, cls, id) {
        svg.setAttribute("class", (cls ? cls + " " : "") + "icon");
        var use = svg.querySelector("use");
        if (use) {
            use.setAttribute("href", ICON_SPRITE + "#" + id);
        }
    }

    function $(selector, root) {
        return (root || document).querySelector(selector);
    }
    function $$(selector, root) {
        return Array.prototype.slice.call((root || document).querySelectorAll(selector));
    }
    var esc = U.esc;
    function setText(key, value) {
        $$('[data-bind="' + key + '"]').forEach(function (el) {
            el.textContent = value;
        });
    }
    function setHtml(key, html) {
        $$('[data-html="' + key + '"]').forEach(function (el) {
            el.innerHTML = html;
        });
    }
    function setTone(el, base, tone) {
        Array.prototype.slice.call(el.classList).forEach(function (c) {
            if (c.indexOf(base + "--") === 0) {
                el.classList.remove(c);
            }
        });
        if (tone) {
            el.classList.add(base + "--" + tone);
        }
    }
    function bindTone(key, base, tone) {
        $$('[data-bind="' + key + '"]').forEach(function (el) {
            setTone(el, base, tone);
        });
    }
    function clamp(v, min, max) {
        return Math.max(min, Math.min(max, v));
    }
    function kg(v) {
        return U.formatNumber(v, 1) + " kg";
    }
    // Kilo değişiminin rengi hedef türüne göre belirlenir: zayıflamada düşüş, kilo almada artış olumlu; korumada ±1 kg içi olumlu.
    function lossTone(diff, mode) {
        if (mode === "maintain") {
            return Math.abs(diff) <= 1 ? "positive" : "warning";
        }
        var d = mode === "gain" ? -diff : diff;
        return d < 0 ? "positive" : d > 0 ? "warning" : "muted";
    }

    // Gram metni: küçük değerlerde bir ondalık basamak ("0,6 g"), büyüklerde tam sayı ("28 g").
    function gramText(v) {
        return U.formatNumber(v, v < 10 ? 1 : 0) + " g";
    }
    // Yemek öneri listesindeki kısa makro özeti: "Protein 9 g · Karb. 24 g · Yağ 13 g · Şeker 5 g". digits: ondalık basamak sayısı.
    function macroLine(m, digits) {
        return (
            "Protein " +
            U.formatNumber(m.protein, digits) +
            " g · Karb. " +
            U.formatNumber(m.carbs, digits) +
            " g · Yağ " +
            U.formatNumber(m.fat, digits) +
            " g · Şeker " +
            U.formatNumber(m.sugar, digits) +
            " g"
        );
    }
    // Günün toplamı metni: 3 satır parçası olarak üretilir (kcal / protein + karbonhidrat / yağ + şeker).
    // Masaüstünde parçalar " · " ile tek satırda akar (görünüm eskisiyle aynı); mobilde CSS parçaları alt alta dizer.
    // Şeker (sugar), karbonhidrat (carbs) değerinin bir alt kümesidir; ayrıca toplama eklenmez, yalnızca bilgi amaçlı gösterilir.
    // Veritabanı dışı yemekler makro hesabına katılmaz.
    function renderDayTotalText(el, kcal, m) {
        function line(text) {
            var s = document.createElement("span");
            s.className = "daily-page-total-line";
            s.textContent = text;
            return s;
        }
        function breakSep() {
            var s = document.createElement("span");
            s.className = "daily-page-total-sep";
            s.textContent = " · ";
            return s;
        }
        el.textContent = "";
        if (kcal === null) {
            return;
        }
        el.appendChild(line("Günün toplamı: " + U.formatNumber(kcal, 0) + " kcal"));
        if (!m || !m.has) {
            return;
        }
        el.appendChild(breakSep());
        el.appendChild(line("Protein " + gramText(m.protein) + " · Karbonhidrat " + gramText(m.carbs)));
        el.appendChild(breakSep());
        el.appendChild(
            line(
                "Yağ " + gramText(m.fat) + " · Şeker " + gramText(m.sugar) +
                    (m.missing ? " (" + m.missing + " yemek hariç)" : "")
            )
        );
    }

    function setProgress(name, percent, warn) {
        $$('[data-progress="' + name + '"]').forEach(function (bar) {
            $(".progress-fill", bar).style.setProperty("--value", String(clamp(percent, 0, 100)));
            bar.classList.toggle("progress--warning", !!warn);
        });
    }
    function progressHtml(percent, modifier) {
        return (
            '<div class="progress' +
            (modifier ? " progress--" + modifier : "") +
            '"><div class="progress-fill" style="--value:' +
            clamp(percent, 0, 100).toFixed(1) +
            '"></div></div>'
        );
    }
    function emptyState(title, text) {
        return (
            '<div class="empty-state"><p class="empty-state-title">' +
            esc(title) +
            "</p>" +
            (text ? '<p class="empty-state-text">' + esc(text) + "</p>" : "") +
            "</div>"
        );
    }
    function statList(key, rows) {
        var html = rows
            .map(function (r) {
                return (
                    '<div class="stat-list-item"><dt class="stat-list-label">' +
                    esc(r.label) +
                    '</dt><dd class="stat-list-value' +
                    (r.tone ? " stat-list-value--" + r.tone : "") +
                    '">' +
                    esc(r.value) +
                    "</dd></div>"
                );
            })
            .join("");
        $$('[data-stats="' + key + '"]').forEach(function (el) {
            el.innerHTML = html;
        });
    }
    function chartEl(name) {
        return $('[data-chart="' + name + '"]');
    }

    /* ----------------------------------------------------------------------
       Bildirim ve onay penceresi
    ---------------------------------------------------------------------- */
    function toast(message, type) {
        var kind = type || "success";
        var icons = { success: "hi-checkmark-circle-02", error: "hi-alert-circle", info: "hi-information-circle", warning: "hi-alert-01" };
        var el = document.createElement("div");
        el.className = "toast toast--" + kind;
        el.setAttribute("role", kind === "error" ? "alert" : "status");
        el.innerHTML =
            iconHtml("toast-icon", icons[kind]) + '<p class="toast-message">' + esc(message) + "</p>";
        $(".toast-area").appendChild(el);
        setTimeout(
            function () {
                el.remove();
            },
            kind === "error" ? 7000 : 3500,
        );
    }

    function report(result, successMessage) {
        if (result.ok) {
            if (successMessage) {
                toast(successMessage, "success");
            }
            return true;
        }
        toast(result.message || "İşlem tamamlanamadı.", "error");
        return false;
    }

    function confirmAction(options) {
        return new Promise(function (resolve) {
            var dialog = $(".confirm-dialog");
            if (typeof dialog.showModal !== "function") {
                resolve(window.confirm(options.title + "\n\n" + options.message));
                return;
            }
            $(".confirm-dialog-title", dialog).textContent = options.title;
            $(".confirm-dialog-message", dialog).textContent = options.message;
            var ok = $('[value="confirm"]', dialog);
            $(".button-label", ok).textContent = options.confirmLabel || "Sil";
            ok.className = "button " + (options.danger === false ? "button--primary" : "button--danger");
            dialog.returnValue = "";
            function onClose() {
                dialog.removeEventListener("close", onClose);
                resolve(dialog.returnValue === "confirm");
            }
            dialog.addEventListener("close", onClose);
            dialog.showModal();
        });
    }

    /* ----------------------------------------------------------------------
       Form yardımcıları
    ---------------------------------------------------------------------- */
    function setFieldError(input, message) {
        var field = input.closest(".field");
        if (!field) {
            return;
        }
        field.classList.toggle("field--invalid", !!message);
        input.setAttribute("aria-invalid", message ? "true" : "false");
        var err = $(".field-error", field);
        if (!err && message) {
            err = document.createElement("span");
            err.className = "field-error";
            field.appendChild(err);
        }
        if (err) {
            err.textContent = message || "";
        }
    }
    function clearErrors(root) {
        $$(".field-input", root).forEach(function (input) {
            setFieldError(input, "");
        });
    }
    // Boş -> null. Hatalıysa {error}. mark: alanı hata ile işaretle.
    function readNumber(input, spec, mark, required) {
        var raw = input.value.trim().replace(",", ".");
        var result = { value: null, error: "" };
        if (input.validity && input.validity.badInput) {
            result.error = "Geçerli bir sayı girin.";
        } else if (raw === "") {
            if (required) {
                result.error = "Bu alan zorunlu.";
            }
        } else {
            var n = Number(raw);
            if (!isFinite(n)) {
                result.error = "Geçerli bir sayı girin.";
            } else if (n < spec[0] || n > spec[1]) {
                result.error = U.formatNumber(spec[0], 2) + " – " + U.formatNumber(spec[1], 2) + " arasında olmalı.";
            } else {
                result.value = n;
            }
        }
        if (mark) {
            setFieldError(input, result.error);
        }
        return result;
    }
    function numberToInput(v) {
        return v === null || v === undefined ? "" : String(v);
    }

    /* ----------------------------------------------------------------------
       Gezinme
    ---------------------------------------------------------------------- */
    function pageFromHash() {
        var h = (window.location.hash || "").replace("#", "");
        var start = S.get().settings.startPage;
        return PAGES[h] ? h : PAGES[start] ? start : "overview";
    }

    function showPage(name) {
        if (!S.isSetupComplete() && !ui.tour) {
            name = "settings";
        }
        if (ui.dirty && ui.page === "daily" && name !== "daily") {
            commitDaily(false);
        }
        ui.page = name;
        setMacroMore(false);
        $$("[data-page-section]").forEach(function (el) {
            el.hidden = el.getAttribute("data-page-section") !== name;
        });
        document.title = PAGES[name] + " · Diyetistan";
        render();
        window.scrollTo(0, 0);
    }

    // Genel Bakış (mobil): "Makro detayı" popover'ını açar / kapatır.
    function setMacroMore(open) {
        var pop = $("[data-macro-more-popover]");
        var btn = $("[data-macro-more-toggle]");
        if (!pop || !btn) {
            return;
        }
        pop.hidden = !open;
        btn.setAttribute("aria-expanded", open ? "true" : "false");
    }

    function renderNav() {
        $$("[data-nav]").forEach(function (link) {
            var active = link.getAttribute("data-nav") === ui.page;
            link.classList.toggle("app-sidebar-nav-link--active", active);
            if (active) {
                link.setAttribute("aria-current", "page");
            } else {
                link.removeAttribute("aria-current");
            }
        });
    }

    function renderBanner() {
        var issue = S.status().issue;
        var needsSetup = !issue && !S.isSetupComplete();
        var banner = $("[data-alert]");
        banner.hidden = !issue && !needsSetup;
        if (issue) {
            $("[data-alert-message]").textContent = issue.message;
        } else if (needsSetup) {
            $("[data-alert-message]").textContent =
                "Başlamak için Kişisel Bilgiler ve Kişisel Hedefler alanlarının tamamını doldurup Ayarları Kaydet düğmesine basın.";
        }
    }

    function renderDatePickers() {
        $$("[data-date-input]").forEach(function (input) {
            input.value = ui.date;
        });
    }

    function renderSegmented(name, value) {
        $$('[data-segmented="' + name + '"] .segmented-button').forEach(function (btn) {
            var active = btn.getAttribute("data-value") === value;
            btn.classList.toggle("segmented-button--active", active);
            btn.setAttribute("aria-pressed", active ? "true" : "false");
        });
    }

    var LOGO_DEFAULT = "assets/logo/logo-green.svg";
    var THEME_LOGOS = {
        pink: "assets/logo/logo-pink.svg",
        purple: "assets/logo/logo-purple.svg",
        blue: "assets/logo/logo-blue.svg",
    };

    function applyTheme() {
        var theme = S.get().settings.theme;
        if (theme !== "dark" && !THEME_LOGOS[theme]) {
            theme = "light";
        }
        document.documentElement.setAttribute("data-theme", theme);
        // Pembe, mor ve mavi temada uygulama içindeki logolar ve sekme simgesi tema renginde olur (giriş ekranı değişmez).
        var logo = THEME_LOGOS[theme] || LOGO_DEFAULT;
        $$(".app-topbar-logo, .app-sidebar-brand-logo").forEach(function (img) {
            if (img.getAttribute("src") !== logo) {
                img.setAttribute("src", logo);
            }
        });
        var icon = document.querySelector('link[rel="icon"]');
        if (icon && icon.getAttribute("href") !== logo) {
            icon.setAttribute("href", logo);
        }
    }

    // Seri rozeti: Ayarlar ve Yönetim sayfalarında ve hiç sayılan gün yokken gizlidir.
    function renderStreak() {
        var appEl = $(".app");
        if (appEl) {
            appEl.setAttribute("data-page", ui.page);
        }
        var st = C.streak(S.get().days, U.today(), S.get().weights);
        var visible = ui.page !== "settings" && ui.page !== "admin" && st.total > 0;
        $$("[data-streak]").forEach(function (btn) {
            btn.hidden = !visible;
            btn.classList.toggle("streak-badge--done", st.todayDone);
            btn.setAttribute("aria-label", "Seri: " + st.current + " gün");
        });
        $$("[data-streak-count]").forEach(function (el) {
            el.textContent = String(st.current);
        });
        var pop = $("[data-streak-pop]");
        if (!visible) {
            setStreakOpen(false);
            return;
        }
        $("[data-streak-current]").textContent = st.current + " gün";
        $("[data-streak-longest]").textContent = st.longest + " gün";
        var week = $("[data-streak-week]");
        week.textContent = "";
        st.week.forEach(function (d) {
            var cell = document.createElement("div");
            cell.className = "streak-pop-day";
            var dot = document.createElement("span");
            dot.className = "streak-pop-dot" + (d.done ? " streak-pop-dot--done" : "");
            var lab = document.createElement("span");
            lab.textContent = d.label;
            cell.appendChild(dot);
            cell.appendChild(lab);
            week.appendChild(cell);
        });
        $("[data-streak-note]").textContent = st.todayDone
            ? "Bugün kaydın var, seri devam ediyor."
            : "Bugün henüz kayıt yok. Öğün, su, kahve ya da kilo girince seri sürer.";
        if (pop && !pop.hidden) {
            placeStreakPop();
        }
    }

    function visibleStreakBadge() {
        var found = null;
        $$("[data-streak]").forEach(function (b) {
            if (!found && b.offsetParent !== null) {
                found = b;
            }
        });
        return found;
    }

    function placeStreakPop() {
        var pop = $("[data-streak-pop]");
        var badge = visibleStreakBadge();
        if (!pop || !badge) {
            return;
        }
        var r = badge.getBoundingClientRect();
        pop.style.top = Math.round(r.bottom + 8) + "px";
        pop.style.left = Math.max(8, Math.min(Math.round(r.left), window.innerWidth - 240 - 8)) + "px";
    }

    function setStreakOpen(open) {
        var pop = $("[data-streak-pop]");
        if (!pop) {
            return;
        }
        if (open && !visibleStreakBadge()) {
            open = false;
        }
        pop.hidden = !open;
        $$("[data-streak]").forEach(function (b) {
            b.setAttribute("aria-expanded", open ? "true" : "false");
        });
        if (open) {
            placeStreakPop();
        }
    }

    function bindStreak() {
        document.addEventListener("click", function (e) {
            var pop = $("[data-streak-pop]");
            if (!pop) {
                return;
            }
            if (e.target.closest("[data-streak]")) {
                setStreakOpen(pop.hidden);
            } else if (!pop.hidden && !e.target.closest("[data-streak-pop]")) {
                setStreakOpen(false);
            }
        });
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape") {
                setStreakOpen(false);
            }
        });
        window.addEventListener("resize", function () {
            setStreakOpen(false);
        });
    }

    function render() {
        applyTheme();
        renderNav();
        renderStreak();
        renderBanner();
        renderDatePickers();
        var fns = {
            overview: renderOverview,
            daily: renderDaily,
            weight: renderWeightPage,
            reports: renderReports,
            friends: function () {
                if (window.DiyetistanFriends && typeof window.DiyetistanFriends.render === "function") {
                    window.DiyetistanFriends.render();
                }
            },
            settings: renderSettings,
        };
        if (IS_ADMIN) {
            fns.admin = function () {
                if (window.DiyetistanAdmin && typeof window.DiyetistanAdmin.render === "function") {
                    window.DiyetistanAdmin.render();
                }
            };
        }
        fns[ui.page]();
    }

    function changeDate(value) {
        if (!U.isDateString(value)) {
            renderDatePickers();
            return;
        }
        if (ui.page === "daily" && ui.dirty && !commitDaily(false)) {
            renderDatePickers();
            return;
        }
        ui.date = value;
        render();
    }

    /* ----------------------------------------------------------------------
       1. Genel Bakış
    ---------------------------------------------------------------------- */
    function overviewRangeStart(end) {
        var map = {
            "1w": U.addDays(end, -6),
            "1m": U.addDays(U.addMonths(end, -1), 1),
            "3m": U.addDays(U.addMonths(end, -3), 1),
            "6m": U.addDays(U.addMonths(end, -6), 1),
        };
        return map[ui.overviewRange];
    }

    function renderOverview() {
        var data = S.get();
        var p = data.profile,
            g = data.goals;
        var hour = new Date().getHours();
        var greeting = hour < 5 ? "İyi geceler" : hour < 12 ? "Günaydın" : hour < 18 ? "İyi günler" : "İyi akşamlar";
        setText("greeting", p.name ? greeting + ", " + p.name : greeting);
        setText(
            "overviewDescription",
            ui.date === U.today()
                ? "Bugünün özeti ve son kayıtların burada."
                : U.formatDate(ui.date, "full") + " tarihli kayıtlar gösteriliyor.",
        );
        var last = C.lastRecordDate(data);
        setText("lastRecord", last ? "Son kayıt: " + U.formatDate(last, "short") : "Henüz kayıt yok");
        bindTone("lastRecord", "status-badge", last ? "success" : "neutral");

        // Seçili tarihe kadarki en son ölçüm: kilo kartı, hedef yüzdesi, BKİ ve tahmin aynı tarihe göre hesaplanır.
        var cur = C.latestWeight(data, ui.date);
        if (cur) {
            var diff = cur.weight - p.startWeight;
            setText("currentWeight", kg(cur.weight));
            setText("currentWeightNote", diff === 0 ? "Başlangıç kilosunda" : "Başlangıca göre " + U.formatSigned(diff, 1, "kg"));
            bindTone("currentWeightNote", "summary-card-note", lossTone(diff, data.goals.mode));
        } else {
            setText("currentWeight", "—");
            setText("currentWeightNote", "Henüz ölçüm eklenmedi");
            bindTone("currentWeightNote", "summary-card-note", "muted");
        }
        setText("targetWeight", kg(p.targetWeight));
        setText(
            "targetWeightNote",
            g.mode === "maintain"
                ? "Kilo koruma hedefi"
                : "Toplam hedef: " + U.formatNumber(Math.abs(p.startWeight - p.targetWeight), 1) + " kg",
        );

        var gp = C.goalProgress(data, cur);
        var pct = gp ? gp.percent : 0;
        $('[data-donut="goal"]').style.setProperty("--value", String(pct));
        setText("goalPercent", "%" + U.formatNumber(pct, 0));
        setText(
            "goalRemaining",
            gp
                ? g.mode === "maintain"
                    ? gp.remaining > 0
                        ? "Hedef aralığının dışında: " + kg(gp.remaining)
                        : "Kilonu koruyorsun"
                    : gp.remaining > 0
                      ? "Kalan: " + kg(gp.remaining)
                      : "Hedef kiloya ulaşıldı"
                : "Henüz ölçüm yok",
        );

        var day = data.days[ui.date];
        var totals = day ? C.dayTotals(day) : { calories: null };
        if (totals.calories === null) {
            setText("calorieValue", "—");
            setText("calorieNote", "Bu gün için kalori girilmedi");
            setProgress("overviewCalories", 0, false);
        } else {
            var calGoal = C.dailyCalorieGoal(data, ui.date).value;
            var left = calGoal - totals.calories;
            setText("calorieValue", U.formatNumber(totals.calories, 0) + " kcal");
            setText(
                "calorieNote",
                left >= 0
                    ? "Hedef " + U.formatNumber(calGoal, 0) + " kcal, kalan " + U.formatNumber(left, 0) + " kcal"
                    : g.mode === "gain"
                      ? "Hedefe ulaşıldı, " + U.formatNumber(-left, 0) + " kcal fazla"
                      : "Hedefin " + U.formatNumber(-left, 0) + " kcal üzerinde",
            );
            // Hedefi aşmak yalnızca zayıflamada (ve koruma aralığının dışındaysa korumada) uyarıdır; kilo almada hedeftir.
            setProgress(
                "overviewCalories",
                (totals.calories / calGoal) * 100,
                left < 0 && !C.calorieGoalMet(g.mode, totals.calories, calGoal),
            );
        }
        // Günlük Kalori kartındaki "P · K · Y" üzerine gelince o günün makroları tooltip'te gösterilir.
        var macros = day ? C.dayMacros(day) : null;
        $('[data-macros="overview"]').hidden = !macros || !macros.has;
        // Mobil: kartın altındaki "Makro detayı" düğmesi aynı metni popover'da gösterir (yalnızca makro verisi varsa).
        $("[data-macro-more]").hidden = !macros || !macros.has;
        if (!macros || !macros.has) {
            setMacroMore(false);
        }
        if (macros && macros.has) {
            var macroText =
                "Protein: " +
                    U.formatNumber(macros.protein, 0) +
                    " g\nKarbonhidrat: " +
                    U.formatNumber(macros.carbs, 0) +
                    " g\nYağ: " +
                    U.formatNumber(macros.fat, 0) +
                    " g\nŞeker: " +
                    U.formatNumber(macros.sugar, 0) +
                    " g" +
                    (macros.missing ? "\nVeritabanı dışı " + macros.missing + " yemek hesaba katılmadı" : "");
            setText("macroTooltip", macroText);
            setText("macroPopover", macroText);
        }

        renderOverviewChart(data);
        setHtml("overviewDaily", overviewDailyHtml(data));
        renderMotivation(data, gp);
        renderForecast(data);
        renderBmi(data, gp);
        renderSegmented("overview", ui.overviewRange);
    }

    function renderOverviewChart(data) {
        var end = ui.date,
            start = overviewRangeStart(end);
        var recs = C.weightsBetween(data, start, end);
        var upTo = data.weights.filter(function (r) {
            return r.date <= end;
        });
        setText("chartCurrent", upTo.length ? kg(upTo[upTo.length - 1].weight) : "—");
        setText("chartStart", kg(data.profile.startWeight));
        setText("chartTarget", kg(data.profile.targetWeight));
        Ch.line(chartEl("overviewWeight"), {
            series: [
                {
                    name: "Kilo",
                    color: "var(--color-primary)",
                    points: recs.map(function (r) {
                        return { date: r.date, y: r.weight };
                    }),
                },
            ],
            refLines: [
                { y: data.profile.startWeight, label: "Başlangıç " + kg(data.profile.startWeight), color: "var(--color-text-muted)" },
                { y: data.profile.targetWeight, label: "Hedef " + kg(data.profile.targetWeight), color: "var(--color-primary-active)" },
            ],
            xDomain: [start, end],
            size: "wide",
            format: kg,
            emptyText: "Bu aralıkta kilo ölçümü yok. Kilo Takibi sayfasından ekleyebilirsin.",
        });
    }

    function overviewDailyHtml(data) {
        var day = data.days[ui.date];
        if (!day || !C.dayHasData(day)) {
            return emptyState("Bu gün için kayıt yok", "Günlük Kayıtlar sayfasından öğünlerini, su ve kahve tüketimini ekleyebilirsin.");
        }
        var html = '<div class="overview-daily">';
        function addMeals(list, nameOf) {
            list.forEach(function (m, i) {
                if (!C.mealHasData(m)) {
                    return;
                }
                html +=
                    '<div class="overview-daily-meal"><div class="overview-daily-meal-head"><h3 class="overview-daily-meal-title">' +
                    esc(nameOf(i)) +
                    "</h3></div>" +
                    '<p class="overview-daily-meal-text">' +
                    (C.mealText(m) ? esc(C.mealText(m).split("\n").join(", ")) : "Açıklama girilmedi") +
                    "</p>" +
                    '<div class="overview-daily-meal-numbers"><span class="overview-daily-meal-number">' +
                    (m.calories === null ? "—" : U.formatNumber(m.calories, 0)) +
                    " kcal</span></div></div>";
            });
        }
        addMeals(day.meals, C.mealName);
        addMeals(day.snacks, C.snackName);
        var waterGoal = C.dailyWaterGoal(data, ui.date).value;
        var goalMl = waterGoal * 1000;
        html +=
            '<div class="overview-daily-water"><div class="overview-daily-water-head"><h3 class="overview-daily-water-title">Su tüketimi</h3><span class="overview-daily-water-value">' +
            U.formatNumber(day.waterMl / 1000, 2) +
            " / " +
            U.formatNumber(waterGoal, 2) +
            " L</span></div>" +
            progressHtml((day.waterMl / goalMl) * 100, "water") +
            "</div>";
        if (day.coffeeSpoons > 0 || day.milkMl > 0) {
            html +=
                '<div class="overview-daily-coffee"><div class="overview-daily-coffee-head"><h3 class="overview-daily-coffee-title">Kahve tüketimi</h3><span class="overview-daily-coffee-value">' +
                U.formatNumber(day.coffeeSpoons, 1) +
                " tatlı kaşığı kahve, " +
                U.formatNumber(day.milkMl, 0) +
                " ml laktozsuz süt</span></div></div>";
        }
        return html + "</div>";
    }

    function renderBmi(data, gp) {
        var p = data.profile;
        var weight = gp ? gp.current : p.startWeight;
        var meters = p.height / 100;
        var bmi = Math.round((weight / (meters * meters)) * 10) / 10;
        var adult = p.age >= 18;
        var missing = !(p.age > 0 && p.height > 0 && weight > 0);
        var group = "",
            status,
            tone;
        if (missing) {
            status = "Bilgiler eksik";
            tone = "information";
        } else if (!adult) {
            status = "Yaşa özel değerlendirme gerekir";
            tone = "information";
        } else if (bmi < 18.5) {
            group = "underweight";
            status = "Zayıf";
            tone = "information";
        } else if (bmi < 25) {
            group = "normal";
            status = "Normal kilolu";
            tone = "normal";
        } else if (bmi < 30) {
            group = "overweight";
            status = "Fazla kilolu";
            tone = "warning";
        } else {
            group = "obese";
            status = bmi < 35 ? "1. derece obez" : bmi < 40 ? "2. derece obez" : "3. derece obez";
            tone = "danger";
        }
        setText("bmiValue", missing ? "—" : U.formatFixed(bmi, 1));
        setText("bmiStatus", status);
        bindTone("bmiStatus", "overview-bmi-status", tone);
        $$(".overview-bmi-scale-item").forEach(function (item) {
            item.classList.toggle("overview-bmi-scale-item--active", item.getAttribute("data-bmi-range") === group);
        });
        setText("bmiDetails", missing ? "" : U.formatNumber(p.height, 0) + " cm · " + kg(weight) + " · " + U.formatNumber(p.age, 0) + " yaş");
        setText(
            "bmiNote",
            missing
                ? "BKİ için Ayarlar'dan bilgilerini tamamla."
                : adult
                ? "Boyuna göre sağlıklı kilo aralığı: " + U.formatNumber(18.5 * meters * meters, 1) + " – " + kg(24.9 * meters * meters)
                : "18 yaş altında BKİ, yaş ve cinsiyete göre yüzdelik dilimle değerlendirilir. Hekiminle konuşabilirsin.",
        );
    }

    function renderMotivation(data, gp) {
        var remaining, message;
        if (!gp) {
            remaining =
                data.goals.mode === "maintain"
                    ? "Koruma hedefi"
                    : U.formatNumber(Math.abs(data.profile.startWeight - data.profile.targetWeight), 1) + " kg hedef";
            message = "İlk ölçümünü ekleyerek ilerlemeni görünür hale getirebilirsin.";
        } else {
            remaining =
                data.goals.mode === "maintain"
                    ? gp.remaining > 0
                        ? kg(gp.remaining) + " aralık dışı"
                        : "Kilonu koruyorsun"
                    : gp.remaining > 0
                      ? kg(gp.remaining) + " kaldı"
                      : "Hedefe ulaştın";
            var pct = gp.percent;
            message =
                pct <= 0
                    ? "Yolun başındasın. Düzenli kayıt, ilerlemeyi görmenin en kolay yolu."
                    : pct < 40
                      ? "İlerleme başladı. Küçük ve düzenli adımlar zamanla fark yaratır."
                      : pct < 75
                        ? "Yolun önemli bir kısmını geride bıraktın. Kayıtlarını sürdürmen yeterli."
                        : pct < 100
                          ? "Hedefe yaklaştın. Bu süreçte kendine karşı sabırlı olmayı unutma."
                          : "Hedef kilona ulaştın. Sonraki adımı belirlemek için hekiminle konuşabilirsin.";
        }
        var percent = gp ? gp.percent : 0;
        var stages = [
            { from: 100, icon: "hi-trophy", text: "Hedef tamam!" },
            { from: 75, icon: "hi-flag-01", text: "Son düzlük" },
            { from: 50, icon: "hi-flash", text: "Yarıyı geçtin" },
            { from: 25, icon: "hi-dumbbell-01", text: "Ritmi yakaladın" },
            { from: 0.01, icon: "hi-fire-02", text: "Isınma turu" },
            { from: 0, icon: "hi-rocket-01", text: "Başlangıç çizgisi" },
        ];
        var stage = stages.filter(function (s) {
            return percent >= s.from;
        })[0];
        $$('[data-bind-icon="motivationIcon"]').forEach(function (el) {
            setIcon(el, "overview-motivation-hero-badge", stage.icon);
        });
        setText("motivationStage", stage.text);
        $$(".overview-motivation-steps-item").forEach(function (item) {
            item.classList.toggle("overview-motivation-steps-item--reached", percent >= Number(item.getAttribute("data-step")));
        });
        setText("motivationRemaining", remaining);
        setText("motivationMessage", message);
        setProgress("motivation", percent, false);
    }

    function renderForecast(data) {
        var f = C.forecast(data, ui.date);
        var kcal = function (v) {
            return U.formatNumber(v, 0) + " kcal";
        };
        var months = data.goals.months;
        var mode = data.goals.mode;
        var value = "—",
            change = "",
            message = "",
            tdee = "—",
            intake = "—",
            deficit = "—";
        var deficitLabel = mode === "gain" ? "Günlük fazla" : mode === "maintain" ? "Günlük fark" : "Günlük açık";
        // Boş yaş "18 yaş altı" sayılmasın; bilgiler eksikse yalnızca tamamlama uyarısı gösterilir.
        var ageKnown = data.profile.age > 0;
        var incomplete = !(ageKnown && f.status === "minor") && !S.isSetupComplete();
        if (incomplete) {
            message = "Tahmin için Ayarlar'dan bilgilerini tamamla.";
        } else if (f.status === "minor") {
            message = "18 yaş altında kilo tahmini gösterilmez. Hekiminle konuşabilirsin.";
        } else if (f.status === "reached") {
            value = kg(f.weight);
            change = "Hedefe ulaştın";
            message =
                mode === "gain"
                    ? "Güncel kilon hedef kilonun üstünde ya da hedefte. Sonraki adımı hekiminle konuşabilirsin."
                    : "Güncel kilon hedef kilonun altında ya da hedefte. Sonraki adımı hekiminle konuşabilirsin.";
        } else if (f.status === "underweight") {
            value = kg(f.weight);
            change = "Tahmin gösterilmez";
            message =
                "Kilon sağlıklı aralığın altında (BKİ " +
                U.formatNumber(f.bmi, 1) +
                "). Kilo verme tahmini gösterilmez; hekiminle ya da diyetisyeninle konuş.";
        } else if (f.status === "empty") {
            message =
                "Tahmin için son " +
                f.windowDays +
                " günde (bugün hariç) en az bir ana öğünü girilmiş en az " +
                f.minDays +
                " gün gerekiyor. Şu an " +
                f.loggedDays +
                " gün var.";
        } else if (f.status === "lowIntake") {
            tdee = kcal(f.tdee);
            intake = kcal(f.intake) + " (" + f.loggedDays + " gün)";
            value = "—";
            change = "Tahmin gösterilmez";
            message =
                "Son " +
                f.windowDays +
                " günde ortalama alımın güvenli alt sınırın altında. Bu alımla kilo tahmini gösterilmez; çok düşük kalorili beslenmeden önce hekiminle ya da diyetisyeninle konuş. Eksik kayıt girdiysen günlerini tamamlayabilirsin.";
        } else {
            tdee = kcal(f.tdee);
            intake = kcal(f.intake) + " (" + f.loggedDays + " gün)";
            if (mode === "gain") {
                deficit = f.deficit < 0 ? kcal(-f.deficit) : "Yok";
            } else if (mode === "maintain") {
                deficit = U.formatSigned(-f.deficit, 0, "kcal");
            } else {
                deficit = f.deficit > 0 ? kcal(f.deficit) : "Yok";
            }
            if (mode === "maintain") {
                // Kilo korumada sayı olarak 12 ay sonraki kilo değil, korumak için günlük kalori gösterilir.
                value = "≈ " + kcal(f.tdee);
                change = "Kilonu korumak için günlük";
                if (!f.reliable) {
                    message =
                        "Aylık değişimi tahmin etmek için en az " +
                        f.minReliableDays +
                        " günlük kayıt gerekiyor. Şu an " +
                        f.loggedDays +
                        " gün var.";
                } else if (Math.abs(f.monthlyChange) < 0.25) {
                    message = "Bu alımla kilon yaklaşık aynı kalır.";
                } else {
                    message =
                        "Bu alımla ayda yaklaşık " +
                        kg(Math.abs(f.monthlyChange)) +
                        (f.monthlyChange < 0 ? " verirsin." : " alırsın.");
                }
            } else if (f.status === "surplus") {
                value = kg(f.weight);
                change = "Kilo değişmez / artar";
                message = "Son " + f.windowDays + " günde ortalama alım, günlük harcamanın altına inmiyor; bu gidişle kilo verilmez.";
            } else if (f.status === "deficit") {
                value = kg(f.weight);
                change = "Kilo değişmez / azalır";
                message = "Son " + f.windowDays + " günde ortalama alım, günlük harcamanın üstüne çıkmıyor; bu gidişle kilo alınmaz.";
            } else if (f.status === "stable") {
                value = "≈ " + kg(f.projected);
                change = months + " ayda kilo korunur";
                message = "Bu gidişle kilon yaklaşık aynı kalır.";
            } else if (mode === "gain") {
                value = "≈ " + kg(f.projected);
                change = months + " ayda ≈ +" + kg(f.gain);
                message = f.reachesTarget
                    ? "Bu gidişle hedef kiloya ulaşılır."
                    : f.plateau
                      ? "Bu alımla kilon yaklaşık " + kg(f.projected) + " civarında dengelenir; harcaman kiloyla birlikte artar."
                      : f.capped
                        ? "Tahmin, haftada 0,5 kg güvenli sınırında tutuldu."
                        : "Bu gidişle " + months + " ay sonraki tahmini kilon.";
            } else {
                value = "≈ " + kg(f.projected);
                change = months + " ayda ≈ −" + kg(f.loss);
                message = f.reachesTarget
                    ? "Bu gidişle hedef kiloya ulaşılır."
                    : f.bmiLimited
                      ? "Tahmin, sağlıklı BKİ alt sınırında (18,5) durduruldu; hedef kilon bu sınırın altında."
                      : f.plateau
                        ? "Bu alımla kilon yaklaşık " + kg(f.projected) + " civarında dengelenir; harcaman kiloyla birlikte düşer."
                        : f.capped
                          ? "Tahmin, haftada 1 kg güvenli sınırında tutuldu."
                          : "Bu gidişle " + months + " ay sonraki tahmini kilon.";
            }
        }
        if (f.confidence && !incomplete) {
            var confLabel = f.confidence === "high" ? "yüksek" : f.confidence === "mid" ? "orta" : "düşük";
            message +=
                " Tahmin güveni: " +
                confLabel +
                " (" +
                f.loggedDays +
                " gün kayıt" +
                (f.weightAge !== null ? ", son kilo ölçümü " + (f.weightAge === 0 ? "bugün" : f.weightAge + " gün önce") : "") +
                ")." +
                (f.confidence === "high" ? "" : " Daha çok gün kaydet ve kilonu güncel tut.");
        }
        setText("forecastTitle", mode === "maintain" ? "Kilo Koruma Özeti" : months > 0 ? months + " Aylık Kilo Tahmini" : "Kilo Tahmini");
        setText("forecastDeficitLabel", deficitLabel);
        setText("forecastValue", value);
        setText("forecastChange", change);
        setText("forecastTdee", tdee);
        setText("forecastIntake", intake);
        setText("forecastDeficit", deficit);
        setText("forecastMessage", message);
    }

    /* ----------------------------------------------------------------------
       2. Günlük Kayıtlar
    ---------------------------------------------------------------------- */
    function dailyForm() {
        return $('[data-form="daily"]');
    }
    // Öğün kartları ve ara öğün kartları aynı şablondan üretilir; ara öğün kartlarında data-snack bulunur.
    function mealCards() {
        return $$(".meal-card:not([data-snack])", dailyForm());
    }
    function snackCards() {
        return $$(".meal-card[data-snack]", dailyForm());
    }
    // Sık yenenler için kart anahtarı: öğünde sıra numarası, ara öğünde "s" + sıra numarası.
    function cardKey(card) {
        return card.hasAttribute("data-snack") ? "s" + card.getAttribute("data-snack") : Number(card.getAttribute("data-meal"));
    }
    function mealField(card, name) {
        return $('[data-field="' + name + '"]', card);
    }
    function dayField(name) {
        return $('[data-field="' + name + '"]', dailyForm());
    }

    // "Yediklerin" alanı yemek satırlarından oluşur; her satırda yemek adı ve o yemeğin kcal değeri vardır.
    // İlk satır sabittir (silinemez), sonradan eklenen satırlar silinebilir.
    function foodItemHtml(food, fixed) {
        // Kayıtlı ürün bağlantısı ve miktar varsa satır bağlı olarak (ürün adı + miktar) geri yüklenir.
        var linked = food.product ? findProductById(food.product) : null;
        var qty = linked && food.amount > 0 ? food.amount : null;
        if (qty === null) {
            linked = null;
        }
        return (
            '<li class="meal-card-foods-item' +
            (fixed ? " meal-card-foods-item--fixed" : "") +
            '"' +
            (linked ? ' data-product="' + esc(linked.id) + '"' : "") +
            '><div class="meal-card-foods-item-name"><input class="field-input" type="text" maxlength="200" data-field="food" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" placeholder="Yemek adı" value="' +
            esc(linked ? linked.name : food.name) +
            '" /><ul class="meal-card-foods-item-suggestions" role="listbox" hidden></ul></div>' +
            '<div class="meal-card-foods-item-amount"' +
            (linked ? "" : " hidden") +
            '><input class="field-input" type="number" min="0" max="100000" step="any" inputmode="decimal" data-field="foodAmount" placeholder="Miktar" aria-label="Miktar"' +
            (linked ? ' value="' + esc(String(qty)) + '"' : "") +
            ' /><span class="meal-card-foods-item-amount-unit" data-food-unit>' +
            (linked ? esc(linked.unit) : "") +
            "</span></div>" +
            '<label class="field meal-card-foods-item-calories"><input class="field-input" type="number" min="0" max="10000" step="1" inputmode="numeric" data-field="foodCalories" placeholder="0" aria-label="Kalori (kcal)" value="' +
            numberToInput(food.calories) +
            '" /><span class="meal-card-foods-item-calories-unit">kcal</span></label>' +
            '<button class="button button--secondary button--icon" type="button" data-action="food-remove" aria-label="Yemeği sil"' +
            (fixed ? ' tabindex="-1" aria-hidden="true"' : "") +
            '><svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-cancel-01"></use></svg></button>' +
            // Mobilde satırın tamamını kaplayan görünmez düğme: dokununca "Yemek ekle" paneli düzenleme modunda açılır.
            '<button class="meal-card-foods-item-row-open" type="button" data-action="food-row-open" aria-label="' +
            esc(foodLabelText(linked ? linked.name : food.name, qty, linked ? linked.unit : "", food.calories)) +
            '"></button></li>'
        );
    }
    // Satır düğmesinin erişilebilir adı: "Beyaz peynir, 50 g, 134 kcal, düzenle".
    function foodLabelText(name, qty, unit, kcal) {
        var parts = [String(name || "").trim() || "Yemek"];
        if (qty > 0 && unit) {
            parts.push(U.formatNumber(qty, 2) + " " + unit);
        }
        if (kcal !== null && kcal !== undefined && kcal !== "" && isFinite(Number(kcal))) {
            parts.push(U.formatNumber(Number(kcal), 0) + " kcal");
        }
        parts.push("düzenle");
        return parts.join(", ");
    }
    // Miktar veya kcal değişince satır düğmelerinin etiketleri bayatlamasın.
    function syncRowOverlayLabels(card) {
        $$(".meal-card-foods-item", card).forEach(function (row) {
            var btn = $(".meal-card-foods-item-row-open", row);
            if (!btn) {
                return;
            }
            var linked = findProductById(row.getAttribute("data-product"));
            var qty = Number($('[data-field="foodAmount"]', row).value);
            // Mobilde miktar metni birimine bitişik görünsün diye kutu genişliği karakter sayısına göre ayarlanır.
            row.style.setProperty("--amount-ch", String(Math.max(1, $('[data-field="foodAmount"]', row).value.length)));
            btn.setAttribute(
                "aria-label",
                foodLabelText($('[data-field="food"]', row).value, linked ? qty : 0, linked ? linked.unit : "", $('[data-field="foodCalories"]', row).value.trim()),
            );
        });
    }
    function writeFoods(card, foods) {
        var list = foods && foods.length ? foods : [{ name: "", calories: null }];
        $("[data-foods-list]", card).innerHTML = list
            .map(function (food, i) {
                return foodItemHtml(food, i === 0);
            })
            .join("");
        syncKcalLocks($("[data-foods-list]", card));
    }
    // Yemek adı ve kcal değerlerini okur. strict=true ise adı girilmiş yemeğin kcal değeri zorunludur.
    function readFoods(card, mark, strict) {
        var foods = [];
        var errors = [];
        $$(".meal-card-foods-item", card).forEach(function (item) {
            var name = $('[data-field="food"]', item).value.trim();
            var linked = findProductById(item.getAttribute("data-product"));
            var qty = Number($('[data-field="foodAmount"]', item).value);
            var kcal = readNumber($('[data-field="foodCalories"]', item), SPEC.mealCalories, mark, strict && !!name);
            if (kcal.error) {
                errors.push(kcal.error);
            }
            if (name || kcal.value !== null) {
                var food = { name: name, calories: kcal.value };
                if (linked && qty > 0) {
                    food.product = linked.id;
                    food.amount = qty;
                    food.unit = linked.unit;
                }
                foods.push(food);
            }
        });
        return { foods: foods, errors: errors };
    }
    function addFood(card) {
        var list = $("[data-foods-list]", card);
        list.insertAdjacentHTML("beforeend", foodItemHtml({ name: "", calories: null }, false));
        syncKcalLocks(list);
        $$('[data-field="food"]', list).pop().focus();
    }

    // Günlük kayıt kartları iki sütunda boşluksuz dizilir. Sütun içi akışı CSS tek başına kuramadığı için
    // (grid satırları 1px) her kartın kapladığı satır sayısı kartın kendi yüksekliğinden hesaplanır.
    var masonry = { observer: null, frame: 0 };
    function masonryItems() {
        return $$(".meal-card, .daily-page-details .card", dailyForm());
    }
    function layoutMasonry() {
        var gap = parseFloat(getComputedStyle(dailyForm()).columnGap) || 0;
        var items = masonryItems();
        var spans = items.map(function (el) {
            return Math.ceil(el.getBoundingClientRect().height + gap);
        });
        items.forEach(function (el, i) {
            el.style.gridRowEnd = "span " + Math.max(1, spans[i]);
        });
    }
    function watchMasonry() {
        if (!window.ResizeObserver) {
            layoutMasonry();
            return;
        }
        masonry.observer =
            masonry.observer ||
            new ResizeObserver(function () {
                cancelAnimationFrame(masonry.frame);
                masonry.frame = requestAnimationFrame(layoutMasonry);
            });
        masonryItems().forEach(function (el) {
            masonry.observer.observe(el);
        });
        layoutMasonry();
    }
    // Öğün kartları index.html'deki tek <template>'ten üretilir; sayı sabittir (3 ana öğün + 1 ara öğün),
    // eski kayıtlardaki fazla dolu öğünler ek kart olarak gösterilir.
    // snack=true ise ara öğün kartları üretilir; öğün kartları her zaman ara öğün kartlarından önce gelir.
    function buildMealCards(count, snack) {
        var box = $(".daily-page-meals", dailyForm());
        var tpl = $("[data-meal-template]", box);
        var cards = snack ? snackCards() : mealCards();
        cards.slice(count).forEach(function (card) {
            if (masonry.observer) {
                masonry.observer.unobserve(card);
            }
            card.remove();
        });
        for (var i = cards.length; i < count; i++) {
            var card = document.importNode(tpl.content.firstElementChild, true);
            card.setAttribute(snack ? "data-snack" : "data-meal", String(i));
            $(".meal-card-title", card).textContent = snack ? C.snackName(i) : C.mealName(i);
            box.insertBefore(card, snack ? null : snackCards()[0] || null);
        }
        watchMasonry();
    }

    // Satır tamamen boşsa (ad, kcal ve veritabanı bağı yok) true.
    function isFoodRowEmpty(row) {
        return (
            !row.getAttribute("data-product") &&
            $('[data-field="food"]', row).value.trim() === "" &&
            $('[data-field="foodCalories"]', row).value.trim() === ""
        );
    }
    function mealHasFoods(card) {
        return $$(".meal-card-foods-item", card).some(function (row) {
            return !isFoodRowEmpty(row);
        });
    }
    // Yemeği öğüne ekler. Son satır boşsa yeni satır açmak yerine onu doldurur.
    function addFoodRow(card, food) {
        var list = $("[data-foods-list]", card);
        var rows = $$(".meal-card-foods-item", list);
        var last = rows[rows.length - 1];
        if (last && isFoodRowEmpty(last)) {
            last.outerHTML = foodItemHtml(food, rows.length === 1);
        } else {
            list.insertAdjacentHTML("beforeend", foodItemHtml(food, false));
        }
        syncKcalLocks(list);
    }

    function applySuggestion(input, btn) {
        applyProduct(input, btn.getAttribute("data-product"));
    }

    /* ----------------------------------------------------------------------
       Öğün şablonları
    ---------------------------------------------------------------------- */
    function closeTemplateMenus(except) {
        $$(".meal-card-template", dailyForm()).forEach(function (wrap) {
            if (wrap === except) {
                return;
            }
            $(".meal-card-template-menu", wrap).hidden = true;
            $('[data-action="template-menu"]', wrap).setAttribute("aria-expanded", "false");
        });
    }
    function templateMenuHtml() {
        var html =
            '<li><button class="meal-card-template-menu-item meal-card-template-menu-item--save" type="button" role="menuitem" data-action="template-save"><svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-floppy-disk"></use></svg><span class="meal-card-template-menu-item-name">Bu öğünü şablon olarak kaydet</span></button></li>';
        var list = S.get().templates;
        if (!list.length) {
            html += '<li class="meal-card-template-menu-empty">Henüz kayıtlı şablon yok</li>';
        }
        list.forEach(function (t) {
            html +=
                '<li><button class="meal-card-template-menu-item" type="button" role="menuitem" data-action="template-apply" data-id="' +
                esc(t.id) +
                '"><span class="meal-card-template-menu-item-name">' +
                esc(t.name) +
                '</span><span class="meal-card-template-menu-item-count">' +
                t.foods.length +
                " yemek</span></button></li>";
        });
        return html;
    }
    function toggleTemplateMenu(btn) {
        var menu = $(".meal-card-template-menu", btn.closest(".meal-card-template"));
        if (!menu.hidden) {
            menu.hidden = true;
            btn.setAttribute("aria-expanded", "false");
            return;
        }
        menu.innerHTML = templateMenuHtml();
        menu.hidden = false;
        btn.setAttribute("aria-expanded", "true");
    }
    // Şablon işlemleri depo bildirimiyle tüm sayfayı yeniden çizmez (Ayarlar'daki yazılmamış değerler korunur);
    // yalnızca şablon listesi tazelenir.
    function templateOp(fn) {
        ui.suppress = true;
        var res;
        try {
            res = fn();
        } finally {
            ui.suppress = false;
        }
        if (ui.page === "settings") {
            renderTemplates();
        }
        return res;
    }
    function openTemplateDialog(draft) {
        var dialog = $(".template-dialog");
        var input = $("[data-template-name]", dialog);
        ui.templateDraft = draft;
        $(".template-dialog-title", dialog).textContent =
            draft.mode === "rename" ? "Şablonu Yeniden Adlandır" : "Öğünü Şablon Olarak Kaydet";
        input.value = draft.name || "";
        setFieldError(input, "");
        dialog.showModal();
        input.focus();
        input.select();
    }
    function submitTemplateDialog() {
        var dialog = $(".template-dialog");
        var input = $("[data-template-name]", dialog);
        var draft = ui.templateDraft;
        if (!draft) {
            dialog.close();
            return;
        }
        var name = input.value.trim();
        if (!name) {
            setFieldError(input, "Şablon adı boş olamaz.");
            return;
        }
        var res = templateOp(function () {
            return S.saveTemplate({ id: draft.id, name: name, foods: draft.foods });
        });
        if (!res.ok) {
            setFieldError(input, res.message);
            return;
        }
        dialog.close();
        toast(draft.mode === "rename" ? "Şablon yeniden adlandırıldı." : "Şablon kaydedildi.", "success");
    }
    function saveMealAsTemplate(card) {
        var read = readFoods(card, false, false);
        if (read.errors.length) {
            toast("Kalori alanlarında geçersiz bir değer var.", "error");
            return;
        }
        if (!read.foods.length) {
            toast("Şablon olarak kaydedilecek bir yemek girilmedi.", "error");
            return;
        }
        openTemplateDialog({ mode: "save", foods: read.foods });
    }
    function applyTemplate(card, id) {
        var t = S.get().templates.filter(function (x) {
            return x.id === id;
        })[0];
        if (!t) {
            toast("Şablon bulunamadı.", "error");
            return;
        }
        function run() {
            t.foods.forEach(function (f) {
                addFoodRow(card, { name: f.name, calories: f.calories, product: f.product, amount: f.amount });
            });
            onDailyEdit();
            toast("Şablon öğüne eklendi.", "success");
        }
        if (!mealHasFoods(card)) {
            run();
            return;
        }
        confirmAction({
            title: "Şablon eklensin mi?",
            message: "Bu öğünde zaten yemek var. Şablondaki yemekler mevcut yemeklerin altına eklenecek.",
            confirmLabel: "Ekle",
            danger: false,
        }).then(function (yes) {
            if (yes) {
                run();
            }
        });
    }
    function renameTemplate(id) {
        var t = S.get().templates.filter(function (x) {
            return x.id === id;
        })[0];
        if (t) {
            openTemplateDialog({ mode: "rename", id: t.id, name: t.name });
        }
    }
    function deleteTemplate(id) {
        confirmAction({
            title: "Şablon silinsin mi?",
            message: "Bu şablon kalıcı olarak silinecek. Günlük kayıtların etkilenmez.",
            confirmLabel: "Sil",
        }).then(function (yes) {
            if (!yes) {
                return;
            }
            report(
                templateOp(function () {
                    return S.deleteRecord("templates", id);
                }),
                "Şablon silindi.",
            );
        });
    }
    function renderTemplates() {
        var list = S.get().templates;
        if (!list.length) {
            setHtml(
                "templateRows",
                emptyState(
                    "Henüz şablon yok",
                    "Günlük Kayıtlar sayfasında bir öğün kartındaki Şablon menüsünden öğünü şablon olarak kaydedebilirsin.",
                ),
            );
            return;
        }
        var rows = list
            .map(function (t) {
                var total = null;
                t.foods.forEach(function (f) {
                    if (f.calories !== null) {
                        total = (total || 0) + f.calories;
                    }
                });
                var names = t.foods.map(C.foodLabel).filter(Boolean).join(", ");
                return (
                    "<tr><td>" +
                    esc(t.name) +
                    '</td><td class="data-table-cell data-table-cell--note">' +
                    esc(names) +
                    '</td><td class="data-table-cell data-table-cell--numeric">' +
                    (total === null ? "—" : U.formatNumber(total, 0) + " kcal") +
                    '</td><td class="data-table-cell data-table-cell--actions">' +
                    actionButtons("template", t.id, "Yeniden adlandır") +
                    "</td></tr>"
                );
            })
            .join("");
        setHtml(
            "templateRows",
            '<table class="data-table"><thead><tr><th>Şablon</th><th>Yemekler</th><th class="data-table-cell data-table-cell--numeric">Kalori</th><th></th></tr></thead><tbody>' +
                rows +
                "</tbody></table>",
        );
    }

    // Veritabanından seçilen satır ürüne bağlanır; miktar değişince kcal ürünün baz değerine göre hesaplanır.
    function findProductById(id) {
        return Fd.filter(function (p) {
            return p.id === id;
        })[0];
    }
    // Bağlı satırın kcal alanı salt okunurdur (ürün ve miktardan hesaplanır, makrolarla tutarlı kalır);
    // bağsız (elle yazılan) satırda düzenlenebilir. Kilit durumu yalnızca bu fonksiyondan değişir.
    function setKcalLocked(row, locked) {
        var input = mealField(row, "foodCalories");
        var wrap = input.closest(".meal-card-foods-item-calories");
        input.readOnly = locked;
        wrap.classList.toggle("meal-card-foods-item-calories--locked", locked);
        if (locked) {
            input.setAttribute("aria-readonly", "true");
            input.setAttribute("tabindex", "-1");
            wrap.setAttribute("title", "Veritabanından seçilen yemeğin kcal değeri miktara göre otomatik hesaplanır");
        } else {
            input.removeAttribute("aria-readonly");
            input.removeAttribute("tabindex");
            wrap.removeAttribute("title");
        }
    }
    // Kilit durumunu satırın bağına göre kurar (foodItemHtml ile çizilen satırlar için).
    function syncKcalLocks(root) {
        $$(".meal-card-foods-item", root).forEach(function (row) {
            setKcalLocked(row, row.hasAttribute("data-product"));
        });
    }
    function linkProduct(row, product) {
        row.setAttribute("data-product", product.id);
        $('[data-field="food"]', row).value = product.name;
        $(".meal-card-foods-item-amount", row).hidden = false;
        $('[data-field="foodAmount"]', row).value = String(product.amount);
        $("[data-food-unit]", row).textContent = product.unit;
        mealField(row, "foodCalories").value = String(Math.round(product.calories));
        setKcalLocked(row, true);
    }
    function unlinkProduct(row) {
        row.removeAttribute("data-product");
        $(".meal-card-foods-item-amount", row).hidden = true;
        $('[data-field="foodAmount"]', row).value = "";
        // Mevcut kcal değeri korunur; alan yeniden düzenlenebilir olur.
        setKcalLocked(row, false);
    }
    function recalcFoodCalories(row) {
        var product = findProductById(row.getAttribute("data-product"));
        if (!product) {
            return;
        }
        var raw = $('[data-field="foodAmount"]', row).value.trim();
        var qty = Number(raw);
        mealField(row, "foodCalories").value =
            raw === "" || !(qty >= 0) ? "" : String(Math.round((product.calories * qty) / product.amount));
    }

    // Yemek adı yazılırken yemek veritabanındaki ürünler önerilir; seçilince kcal otomatik gelir.
    function foodSuggestionsEl(input) {
        return $(".meal-card-foods-item-suggestions", input.closest(".meal-card-foods-item"));
    }
    function closeFoodSuggestions() {
        $$(".meal-card-foods-item-suggestions", dailyForm()).forEach(function (ul) {
            ul.hidden = true;
        });
        $$('[data-field="food"]', dailyForm()).forEach(function (input) {
            input.setAttribute("aria-expanded", "false");
        });
    }
    /* ----------------------------------------------------------------------
       Yemek araması (günlük kayıt, yemek paneli ve Ayarlar listesi ortak kullanır)
       - Büyük/küçük harf, Türkçe karakter (ı/i, ş/s, ç/c, ğ/g, ö/o, ü/u) ve kesme işareti
         farkı yok sayılır: "mcdonalds patates", "kizartmasi" gibi aramalar çalışır.
       - Birden çok kelime sırasından bağımsız aranır: "patates mcdonalds" = "mcdonalds patates".
       - Kısaltmalar: "bk" = Burger King, "mcdo" / "mcd" = McDonald's.
       - Sıralama: ada tam başlayanlar, tam kelime eşleşenler, kelime başı eşleşenler, sonra
         içinde geçenler; her grupta az kelimeli ad (genel ürün) önce, eşitlikte veritabanı sırası gelir.
    ---------------------------------------------------------------------- */
    var SEARCH_ALIASES = { bk: "burger king", mcdo: "mcdonalds", mcd: "mcdonalds", macdonalds: "mcdonalds", mcdonald: "mcdonalds" };
    var SEARCH_FOLD = { ı: "i", ç: "c", ğ: "g", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u" };
    var foodSearchKeys = null;

    function searchKey(text) {
        return U.nameKey(text)
            .replace(/[ıçğöşüâîû]/g, function (ch) {
                return SEARCH_FOLD[ch];
            })
            .replace(/['’`´]/g, "")
            .replace(/[^a-z0-9]+/g, " ")
            .trim();
    }
    function foodKeyOf(index) {
        if (!foodSearchKeys || foodSearchKeys.length !== Fd.length) {
            foodSearchKeys = Fd.map(function (p) {
                return searchKey(p.name);
            });
        }
        return foodSearchKeys[index];
    }
    function searchPlan(query) {
        var key = searchKey(query);
        if (!key) {
            return null;
        }
        var tokens = [];
        key.split(" ").forEach(function (t) {
            (SEARCH_ALIASES[t] || t).split(" ").forEach(function (w) {
                tokens.push(w);
            });
        });
        return { full: tokens.join(" "), tokens: tokens };
    }
    // -1: eşleşmez; 0 en iyi ... 3 en zayıf.
    function foodSearchTier(index, plan) {
        var name = foodKeyOf(index);
        if (name.indexOf(plan.full) === 0) {
            return 0;
        }
        var words = name.split(" ");
        var tier = 1;
        for (var i = 0; i < plan.tokens.length; i++) {
            var t = plan.tokens[i];
            if (words.indexOf(t) >= 0) {
                continue;
            }
            var prefix = words.some(function (w) {
                return w.indexOf(t) === 0;
            });
            if (prefix) {
                tier = Math.max(tier, 2);
            } else if (name.indexOf(t) >= 0) {
                tier = 3;
            } else {
                return -1;
            }
        }
        return tier;
    }
    function searchFoods(query, limit) {
        var plan = searchPlan(query);
        if (!plan) {
            return [];
        }
        var hits = [];
        Fd.forEach(function (p, i) {
            var tier = foodSearchTier(i, plan);
            if (tier >= 0) {
                hits.push({ p: p, tier: tier, len: foodKeyOf(i).split(" ").length, i: i });
            }
        });
        hits.sort(function (a, b) {
            return a.tier - b.tier || a.len - b.len || a.i - b.i;
        });
        return hits.slice(0, limit).map(function (h) {
            return h.p;
        });
    }
    function findProducts(query, all) {
        if (all) {
            return Fd.slice(0, 6);
        }
        return searchFoods(query, 20);
    }
    function showFoodSuggestions(input, all) {
        var query = input.value.trim();
        closeFoodSuggestions();
        if (!query && !all) {
            return;
        }
        var list = findProducts(query, all);
        var ul = foodSuggestionsEl(input);
        if (!list.length) {
            return;
        }
        ul.innerHTML = list
            .map(function (p) {
                return (
                    '<li><button class="meal-card-foods-item-suggestion" type="button" tabindex="-1" role="option" data-product="' +
                    esc(p.id) +
                    '"><span class="meal-card-foods-item-suggestion-name">' +
                    esc(p.name) +
                    '</span><span class="meal-card-foods-item-suggestion-calories">' +
                    U.formatNumber(p.calories, 0) +
                    " kcal / " +
                    (p.amount === 1 ? "" : U.formatNumber(p.amount, 0) + " ") +
                    esc(p.unit) +
                    "</span>" +
                    (typeof p.protein === "number"
                        ? '<span class="meal-card-foods-item-suggestion-macros">' + macroLine(p, 1) + "</span>"
                        : "") +
                    "</button></li>"
                );
            })
            .join("");
        ul.hidden = false;
        input.setAttribute("aria-expanded", "true");
    }
    function setActiveSuggestion(ul, index) {
        $$(".meal-card-foods-item-suggestion", ul).forEach(function (btn, i) {
            var on = i === index;
            btn.classList.toggle("meal-card-foods-item-suggestion--active", on);
            btn.setAttribute("aria-selected", on ? "true" : "false");
            if (on && btn.scrollIntoView) {
                btn.scrollIntoView({ block: "nearest" });
            }
        });
    }
    function applyProduct(input, productId) {
        var product = findProductById(productId);
        if (!product) {
            return;
        }
        linkProduct(input.closest(".meal-card-foods-item"), product);
        closeFoodSuggestions();
        onDailyEdit();
    }
    function onFoodKeydown(e) {
        var input = e.target;
        if (!input.matches || !input.matches('[data-field="food"]')) {
            return;
        }
        var ul = foodSuggestionsEl(input);
        var items = $$(".meal-card-foods-item-suggestion", ul);
        var open = !ul.hidden && items.length > 0;
        var active = -1;
        items.forEach(function (btn, i) {
            if (btn.classList.contains("meal-card-foods-item-suggestion--active")) {
                active = i;
            }
        });
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) {
                showFoodSuggestions(input, true);
                ul = foodSuggestionsEl(input);
                if (!ul.hidden) {
                    setActiveSuggestion(ul, 0);
                }
                return;
            }
            var step = e.key === "ArrowDown" ? 1 : -1;
            setActiveSuggestion(ul, (active + step + items.length) % items.length);
        } else if (e.key === "Enter" && open && active >= 0) {
            e.preventDefault();
            applySuggestion(input, items[active]);
        } else if (e.key === "Escape" && open) {
            e.preventDefault();
            closeFoodSuggestions();
        } else if (e.key === "Tab") {
            closeFoodSuggestions();
        }
    }
    // Adı veritabanındaki bir ürünle birebir eşleşiyor ve kcal boşsa kcal otomatik doldurulur.
    function onFoodChange(e) {
        var input = e.target;
        if (!input.matches || !input.matches('[data-field="food"]')) {
            return;
        }
        var row = input.closest(".meal-card-foods-item");
        var kcal = mealField(row, "foodCalories");
        var key = U.nameKey(input.value);
        if (!key || kcal.value.trim() !== "") {
            return;
        }
        var match = Fd.filter(function (p) {
            return U.nameKey(p.name) === key;
        })[0];
        if (match) {
            linkProduct(row, match);
            onDailyEdit();
        }
    }

    function buildScorePickers() {
        $$(".score-picker").forEach(function (picker) {
            var html = "";
            for (var i = 1; i <= 10; i++) {
                html += '<button class="score-picker-button" type="button" data-value="' + i + '" aria-pressed="false">' + i + "</button>";
            }
            picker.innerHTML = html;
            picker.setAttribute("data-selected", "");
        });
    }
    function setScore(name, value) {
        var picker = $('.score-picker[data-score="' + name + '"]');
        picker.setAttribute("data-selected", value === null ? "" : String(value));
        $$(".score-picker-button", picker).forEach(function (btn) {
            var active = Number(btn.getAttribute("data-value")) === value;
            btn.classList.toggle("score-picker-button--active", active);
            btn.setAttribute("aria-pressed", active ? "true" : "false");
        });
    }
    function getScore(name) {
        var v = $('.score-picker[data-score="' + name + '"]').getAttribute("data-selected");
        return v === "" ? null : Number(v);
    }

    function writeDailyForm(day) {
        ui.expandedMealCards = {};
        clearErrors(dailyForm());
        // Sabit 3 ana öğün kartı (Kahvaltı, Öğle Yemeği, Akşam Yemeği); o günde daha fazla dolu öğün kaydı varsa onlar da gösterilir.
        buildMealCards(C.visibleMealCount(S.get(), day));
        mealCards().forEach(function (card, i) {
            writeFoods(card, day.meals[i] ? day.meals[i].foods : []);
        });
        // Ara öğün kartı sabittir: her zaman gösterilir (eski kayıtlarda fazla dolu ara öğün varsa onlar da).
        buildMealCards(C.visibleSnackCount(S.get(), day), true);
        snackCards().forEach(function (card, i) {
            writeFoods(card, day.snacks[i] ? day.snacks[i].foods : []);
        });
        dayField("waterMl").value = day.waterMl > 0 ? String(day.waterMl) : "";
        dayField("coffeeSpoons").value = day.coffeeSpoons > 0 ? String(day.coffeeSpoons) : "";
        dayField("milkMl").value = day.milkMl > 0 ? String(day.milkMl) : "";
        // day.sweet: tatlı isteği puanı (1-10); şeker gramı (sugar) değildir.
        setScore("sweet", day.sweet);
        setScore("hunger", day.hunger);
    }

    // mark=true ise hatalı alanlar işaretlenir. Hatalı değerler null sayılır.
    function readDailyForm(mark, strict) {
        var errors = [];
        if (mark) {
            clearErrors(dailyForm());
        }
        var day = {
            meals: [],
            snacks: [],
            waterMl: 0,
            coffeeSpoons: 0,
            milkMl: 0,
            // sweet: tatlı isteği puanı (1-10); şeker gramı (sugar) ile ilgisi yoktur, sugar bu formdan okunmaz.
            sweet: getScore("sweet"),
            hunger: getScore("hunger"),
            savedAt: "",
        };
        function readCards(cards, target) {
            cards.forEach(function (card) {
                var read = readFoods(card, mark, strict);
                errors = errors.concat(read.errors);
                var cal = null;
                read.foods.forEach(function (f) {
                    if (f.calories !== null) {
                        cal = (cal || 0) + f.calories;
                    }
                });
                target.push({
                    calories: cal,
                    foods: read.foods,
                });
            });
        }
        readCards(mealCards(), day.meals);
        readCards(snackCards(), day.snacks);
        var water = readNumber(dayField("waterMl"), SPEC.waterMl, mark);
        if (water.error) {
            errors.push(water.error);
        }
        day.waterMl = water.value || 0;
        var coffee = readNumber(dayField("coffeeSpoons"), SPEC.coffeeSpoons, mark);
        if (coffee.error) {
            errors.push(coffee.error);
        }
        day.coffeeSpoons = coffee.value || 0;
        var milk = readNumber(dayField("milkMl"), SPEC.milkMl, mark);
        if (milk.error) {
            errors.push(milk.error);
        }
        day.milkMl = milk.value || 0;
        return { day: day, errors: errors };
    }

    function renderDaily() {
        var data = S.get();
        var stored = data.days[ui.date];
        if (!ui.dirty) {
            writeDailyForm(stored || C.emptyDay(data));
        }
        updateDailySummary(readDailyForm(false).day);
        refreshDailyStatus();
    }

    function updateDailySummary(day) {
        var waterGoal = C.dailyWaterGoal(S.get()).value;
        var goalMl = waterGoal * 1000;
        setText("waterValue", U.formatNumber(day.waterMl / 1000, 2) + " L");
        setText("waterTarget", "Günlük hedef " + U.formatNumber(waterGoal, 2) + " L" + (day.waterMl >= goalMl ? ", hedefe ulaşıldı" : ""));
        setProgress("water", (day.waterMl / goalMl) * 100, false);
        var drinks = C.drinkCalories(day);
        var cups = C.coffeeCups(day);
        var cupParts = [];
        if (cups.large > 0) {
            cupParts.push(cups.large + " bardak");
        }
        if (cups.small > 0) {
            cupParts.push(cups.small + " küçük bardak");
        }
        setText("coffeeValue", cupParts.length ? cupParts.join(" + ") : "0 bardak");
        setText("coffeeCalories", U.formatNumber(drinks.total, 0) + " kcal");
        // Her öğün ve ara öğün kartında, girilen yemeklerin toplam kcal değeri.
        function setCardTotals(cards, list) {
            cards.forEach(function (card, i) {
                var el = $("[data-meal-total]", card);
                var cal = list[i] ? list[i].calories : null;
                el.hidden = cal === null;
                el.textContent = cal === null ? "" : "Toplam: " + U.formatNumber(cal, 0) + " kcal";
                // Mobil kompakt görünüm: başlık altındaki kcal, boş öğünün kapalı hali ve satır düğmesi etiketleri.
                var expanded = mealHasFoods(card) || ui.expandedMealCards[cardKey(card)] === true;
                card.setAttribute("data-collapsed", expanded ? "false" : "true");
                var headerTotal = $("[data-meal-header-total]", card);
                headerTotal.hidden = cal === null;
                headerTotal.textContent = cal === null ? "" : U.formatNumber(cal, 0) + " kcal";
                var toggle = $(".meal-card-collapse-toggle", card);
                var cardTitle = $(".meal-card-title", card).textContent;
                toggle.innerHTML =
                    esc(cardTitle) +
                    '<span class="meal-card-collapse-toggle-status">Boş<svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-arrow-right-01"></use></svg></span>';
                toggle.setAttribute("aria-label", cardTitle + ", boş, açmak için dokun");
                syncRowOverlayLabels(card);
                // Öğünün makroları: protein, karbonhidrat ve yağ ayrı kutularda; veritabanı dışı yemekler için not.
                var box = $("[data-meal-macros]", card);
                var mc = list[i] ? C.mealMacros(list[i]) : null;
                box.hidden = !mc || !mc.has;
                if (mc && mc.has) {
                    ["protein", "carbs", "fat", "sugar"].forEach(function (k) {
                        $('[data-macro="' + k + '"]', box).textContent = gramText(mc[k]);
                    });
                    var note = $("[data-macro-note]", box);
                    note.hidden = !mc.missing;
                    note.textContent = mc.missing ? mc.missing + " yemek (veritabanı dışı) hesaba katılmadı" : "";
                }
            });
        }
        setCardTotals(mealCards(), day.meals);
        setCardTotals(snackCards(), day.snacks);
        // Başlığın altındaki günün toplamı şeridi: kcal (kahve ve süt dahil) ve makrolar; en sağda alınan / hedef kalori.
        var dayTotal = $("[data-day-total]");
        var dayCal = C.dayTotals(day).calories;
        dayTotal.hidden = dayCal === null;
        renderDayTotalText($("[data-day-total-text]", dayTotal), dayCal, dayCal === null ? null : C.dayMacros(day));
        var dayGoalEl = $("[data-day-total-goal]", dayTotal);
        var dayGoal = C.dailyCalorieGoal(S.get(), ui.date).value;
        dayGoalEl.hidden = dayCal === null || typeof dayGoal !== "number";
        dayGoalEl.textContent = dayGoalEl.hidden
            ? ""
            : "Günlük alınan kalori: " + U.formatNumber(dayCal, 0) + " / " + U.formatNumber(dayGoal, 0);
    }

    function setSaveStatus(tone, text) {
        setText("saveStatus", text);
        bindTone("saveStatus", "status-badge", tone);
    }
    function refreshDailyStatus() {
        var stored = S.get().days[ui.date];
        if (ui.dirty) {
            setSaveStatus("warning", "Kaydedilmedi");
        } else if (stored && stored.savedAt) {
            setSaveStatus("success", "Kaydedildi, " + U.formatTime(stored.savedAt));
        } else if (stored) {
            setSaveStatus("success", "Kaydedildi");
        } else {
            setSaveStatus("neutral", "Bu gün için kayıt yok");
        }
    }

    function onDailyEdit() {
        ui.dirty = true;
        updateDailySummary(readDailyForm(false).day);
        setSaveStatus("warning", "Kaydedilmedi");
        clearTimeout(ui.autosaveTimer);
        ui.autosaveTimer = setTimeout(function () {
            commitDaily(false);
        }, 700);
    }

    function commitDaily(explicit) {
        clearTimeout(ui.autosaveTimer);
        var r = readDailyForm(true, explicit);
        updateDailySummary(r.day);
        if (r.errors.length) {
            setSaveStatus("danger", "Hatalı alan var");
            // Otomatik kayıtta aynı hata için bildirim bir kez gösterilir; kayıt başarılı olunca sıfırlanır.
            if (explicit || !ui.errorNotified) {
                toast("Hatalı alan var, kayıt yapılmadı. Lütfen işaretli alanları düzeltin.", "error");
            }
            ui.errorNotified = true;
            return false;
        }
        ui.suppress = true;
        var res = S.saveDay(ui.date, r.day);
        ui.suppress = false;
        if (!res.ok) {
            setSaveStatus("danger", "Kaydedilemedi");
            toast(res.message, "error");
            return false;
        }
        ui.dirty = false;
        ui.errorNotified = false;
        refreshDailyStatus();
        // Günlük kayıt depo bildirimini bastırır (ui.suppress); seri rozeti burada elle tazelenir.
        renderStreak();
        if (explicit) {
            toast(res.empty ? "Kaydedilecek bir veri girilmedi." : "Günlük kayıt kaydedildi.", res.empty ? "info" : "success");
        }
        return true;
    }

    function changeWater(delta) {
        var input = dayField("waterMl");
        var current = Number(input.value) || 0;
        input.value = String(clamp(current + delta, 0, SPEC.waterMl[1]));
        onDailyEdit();
    }

    function changeCoffee(delta) {
        var input = dayField("coffeeSpoons");
        var current = Number(input.value) || 0;
        input.value = String(clamp(current + delta, 0, SPEC.coffeeSpoons[1]));
        onDailyEdit();
    }

    function changeMilk(delta) {
        var input = dayField("milkMl");
        var current = Number(input.value) || 0;
        input.value = String(clamp(current + delta, 0, SPEC.milkMl[1]));
        onDailyEdit();
    }

    /* ----------------------------------------------------------------------
       3. Kilo Takibi
    ---------------------------------------------------------------------- */
    // Satır menüsü: dar ekranlarda düzenle/sil seçenekleri tek düğmeyle açılan alt menüde sunulur.
    var rowMenu = { el: null, toggle: null };

    function rowMenuToggle(kind, id, locked) {
        if (locked) {
            return "";
        }
        return (
            '<button class="button button--secondary button--icon button--small row-menu-toggle" type="button" hidden data-action="row-menu" data-kind="' +
            kind +
            '" data-id="' +
            esc(id) +
            '" aria-label="Seçenekler" aria-haspopup="menu" aria-expanded="false"><svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-more-vertical"></use></svg></button>'
        );
    }

    function ensureRowMenu() {
        if (rowMenu.el) {
            return rowMenu.el;
        }
        var el = document.createElement("div");
        el.className = "row-menu";
        el.hidden = true;
        el.innerHTML =
            '<div class="row-menu-panel" role="menu">' +
            '<p class="row-menu-title"></p>' +
            '<button class="row-menu-item" type="button" role="menuitem" data-row-menu-item="edit"><svg class="row-menu-item-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-edit-02"></use></svg><span>Düzenle</span></button>' +
            '<button class="row-menu-item row-menu-item--danger" type="button" role="menuitem" data-row-menu-item="delete"><svg class="row-menu-item-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-delete-02"></use></svg><span>Sil</span></button>' +
            '<button class="row-menu-item row-menu-item--cancel" type="button" data-row-menu-item="cancel"><span>Vazgeç</span></button>' +
            "</div>";
        document.body.appendChild(el);
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape") {
                closeRowMenu();
            }
        });
        window.addEventListener("resize", function () {
            if (window.innerWidth > 880) {
                closeRowMenu();
            }
        });
        rowMenu.el = el;
        return el;
    }

    function openRowMenu(toggle) {
        var el = ensureRowMenu();
        var kind = toggle.getAttribute("data-kind");
        var id = toggle.getAttribute("data-id");
        var row = toggle.closest("tr");
        $(".row-menu-title", el).textContent = row && row.firstElementChild ? row.firstElementChild.textContent : "";
        $('[data-row-menu-item="edit"]', el).setAttribute("data-action", kind + "-edit");
        $('[data-row-menu-item="edit"]', el).setAttribute("data-id", id);
        $('[data-row-menu-item="delete"]', el).setAttribute("data-action", kind + "-delete");
        $('[data-row-menu-item="delete"]', el).setAttribute("data-id", id);
        toggle.setAttribute("aria-expanded", "true");
        rowMenu.toggle = toggle;
        el.hidden = false;
        $('[data-row-menu-item="edit"]', el).focus();
    }

    function closeRowMenu() {
        if (!rowMenu.el || rowMenu.el.hidden) {
            return;
        }
        rowMenu.el.hidden = true;
        if (rowMenu.toggle) {
            rowMenu.toggle.setAttribute("aria-expanded", "false");
            rowMenu.toggle = null;
        }
    }

    // Düzenleme paneli: dar ekranlarda "Düzenle" seçeneği formu yukarıya doldurmak yerine, satır menüsüyle aynı alttan açılan panelde
    // tarih ve kilo alanlarını gösterir. Kaydet ya da Vazgeç ile kapanır; Vazgeç kaydı olduğu gibi bırakır. Not alanı mobilde gizli olduğu
    // için panelde yoktur, kaydedilirken mevcut notu aynen korunur.
    var editSheet = { el: null, form: null, kind: null, id: null, note: "", initial: null };

    function isCompactLayout() {
        return window.matchMedia("(max-width: 880px)").matches;
    }

    /* ----------------------------------------------------------------------
       "Yemek ekle" paneli (mobil, ≤880px): alttan açılan, iki adımlı panel.
       Adım 1: veritabanında arama (ya da elle ekleme). Adım 2: miktar (ya da elle yemek için ad + kcal).
       Mevcut bir satıra dokunmak aynı paneli düzenleme modunda açar. Kayıt biçimi değişmez: satırlar
       yine mevcut yemek satırı alanlarına yazılır, kaydı onDailyEdit ve commitDaily yapar.
    ---------------------------------------------------------------------- */
    var foodSheet = {
        el: null,
        card: null,
        row: null,
        opener: null,
        manual: false,
        product: null,
        manualName: "",
        manualCalories: null,
        amount: 1,
    };

    // Miktar kutusuna yazılacak metin: binlik ayracı yok, ondalık ayracı virgül ("1,5").
    function amountText(n) {
        return String(Math.round(n * 100) / 100).replace(".", ",");
    }

    function ensureFoodSheet() {
        if (foodSheet.el) {
            return foodSheet.el;
        }
        var el = document.createElement("div");
        el.className = "row-menu food-sheet";
        el.hidden = true;
        el.innerHTML =
            '<div class="row-menu-panel food-sheet-panel" role="dialog" aria-modal="true" aria-label="Yemek ekle" tabindex="-1">' +
            '<div class="food-sheet-step" data-food-sheet-step="search">' +
            '<div class="food-sheet-header"><p class="row-menu-title">Yemek ekle</p>' +
            '<button class="button button--secondary button--icon button--small" type="button" data-action="food-sheet-close" aria-label="Kapat"><svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-cancel-01"></use></svg></button></div>' +
            '<label class="food-sheet-search"><svg class="food-sheet-search-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-search-01"></use></svg>' +
            '<input class="field-input" type="text" maxlength="200" autocomplete="off" placeholder="Yemek ara" data-food-sheet-search aria-label="Yemek ara" /></label>' +
            '<p class="food-sheet-count" data-food-sheet-count aria-live="polite"></p>' +
            '<ul class="food-sheet-results" data-food-sheet-results></ul>' +
            '<button class="button button--secondary food-sheet-manual-add" type="button" data-action="food-sheet-manual" hidden></button>' +
            "</div>" +
            '<div class="food-sheet-step" data-food-sheet-step="amount" hidden>' +
            '<div class="food-sheet-header">' +
            '<button class="button button--secondary button--icon button--small" type="button" data-action="food-sheet-back" aria-label="Geri"><svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-arrow-left-01"></use></svg></button>' +
            '<div class="food-sheet-header-text"><p class="food-sheet-item-name" data-food-sheet-item-name></p><p class="food-sheet-item-sub" data-food-sheet-item-sub></p></div>' +
            '<button class="button button--secondary button--icon button--small" type="button" data-action="food-sheet-close" aria-label="Kapat"><svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-cancel-01"></use></svg></button>' +
            "</div>" +
            '<div class="food-sheet-amount" data-food-sheet-amount-box hidden>' +
            '<div class="food-sheet-stepper">' +
            '<button class="food-sheet-stepper-btn" type="button" data-action="food-sheet-amount-minus" aria-label="Azalt"><svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-remove-01"></use></svg></button>' +
            '<div class="food-sheet-stepper-value"><input class="food-sheet-stepper-input" type="text" inputmode="decimal" autocomplete="off" data-food-sheet-amount aria-label="Miktar" /><span class="food-sheet-stepper-unit" data-food-sheet-unit></span></div>' +
            '<button class="food-sheet-stepper-btn" type="button" data-action="food-sheet-amount-plus" aria-label="Artır"><svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-add-01"></use></svg></button>' +
            "</div>" +
            '<div class="food-sheet-chips" data-food-sheet-chips></div>' +
            '<div class="food-sheet-preview"><p class="food-sheet-preview-kcal"><span data-food-sheet-preview-kcal></span> <span class="food-sheet-preview-kcal-unit">kcal</span></p>' +
            '<div class="food-sheet-preview-macros" data-food-sheet-preview-macros>' +
            '<div><span class="food-sheet-preview-macro-label">Protein</span><span data-food-sheet-preview-protein></span></div>' +
            '<div><span class="food-sheet-preview-macro-label">Karb.</span><span data-food-sheet-preview-carbs></span></div>' +
            '<div><span class="food-sheet-preview-macro-label">Yağ</span><span data-food-sheet-preview-fat></span></div>' +
            '<div><span class="food-sheet-preview-macro-label">Şeker</span><span data-food-sheet-preview-sugar></span></div>' +
            "</div></div></div>" +
            '<div class="food-sheet-manual-fields" data-food-sheet-manual-box hidden>' +
            '<label class="field"><span class="field-label">Yemek adı</span><input class="field-input" type="text" maxlength="200" autocomplete="off" data-food-sheet-manual-name /></label>' +
            '<label class="field"><span class="field-label">Kalori (kcal)</span><input class="field-input" type="number" min="0" max="' +
            SPEC.mealCalories[1] +
            '" step="1" inputmode="numeric" data-food-sheet-manual-calories /></label>' +
            '<p class="food-sheet-manual-note">Veritabanı dışı yemek; makro hesaplanamaz.</p>' +
            "</div>" +
            '<div class="food-sheet-actions">' +
            '<button class="button button--primary" type="button" data-action="food-sheet-submit"><span class="button-label" data-food-sheet-submit-label>Ekle</span></button>' +
            '<button class="button button--secondary" type="button" data-action="food-sheet-submit-again" data-food-sheet-add-again>Ekle ve yenisini ekle</button>' +
            '<button class="button button--secondary" type="button" data-action="food-sheet-delete" data-food-sheet-delete hidden>Sil</button>' +
            "</div></div></div>";
        document.body.appendChild(el);

        $("[data-food-sheet-search]", el).addEventListener("input", renderFoodSheetResults);
        $("[data-food-sheet-amount]", el).addEventListener("input", function (e) {
            var raw = e.target.value.trim().replace(",", ".");
            var n = Number(raw);
            foodSheet.amount = raw === "" || !isFinite(n) ? 0 : n;
            renderFoodSheetChips();
            updateFoodSheetPreview();
        });
        // Enter: miktar ya da elle ekleme alanlarında "Ekle/Güncelle" ile aynı işi yapar.
        el.addEventListener("keydown", function (e) {
            if (e.key === "Enter" && e.target.matches("[data-food-sheet-amount], [data-food-sheet-manual-name], [data-food-sheet-manual-calories]")) {
                e.preventDefault();
                submitFoodSheet(false);
            }
        });
        // Panelin dışına dokunmak kapatır.
        el.addEventListener("click", function (e) {
            if (e.target === el) {
                closeFoodSheet();
            }
        });
        document.addEventListener("keydown", function (e) {
            if (el.hidden) {
                return;
            }
            var confirmDialog = $(".confirm-dialog");
            if (confirmDialog && confirmDialog.open) {
                return; // Silme onayı açıkken Esc yalnızca onay penceresini kapatır.
            }
            if (e.key === "Escape") {
                closeFoodSheet();
            } else if (e.key === "Tab") {
                // Odak panelin içinde kalır.
                var items = $$("button, input, [tabindex]:not([tabindex='-1'])", el).filter(function (n) {
                    return !n.disabled && !n.closest("[hidden]") && n.getAttribute("tabindex") !== "-1";
                });
                if (!items.length) {
                    return;
                }
                var first = items[0];
                var last = items[items.length - 1];
                if (e.shiftKey && (document.activeElement === first || !el.contains(document.activeElement))) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && (document.activeElement === last || !el.contains(document.activeElement))) {
                    e.preventDefault();
                    first.focus();
                }
            }
        });
        window.addEventListener("resize", function () {
            if (window.innerWidth > 880) {
                closeFoodSheet();
            }
        });
        foodSheet.el = el;
        return el;
    }

    // Panel araması: ortak akıllı arama (searchFoods); 50 sonuca kadar listelenir.
    function sheetFindProducts(query) {
        return searchFoods(query, 50);
    }

    function renderFoodSheetResults() {
        var el = ensureFoodSheet();
        var query = $("[data-food-sheet-search]", el).value.trim();
        var list = sheetFindProducts(query);
        var countEl = $("[data-food-sheet-count]", el);
        var manualBtn = $('[data-action="food-sheet-manual"]', el);
        if (!query) {
            countEl.textContent = "";
            $("[data-food-sheet-results]", el).innerHTML = "";
            manualBtn.hidden = true;
            return;
        }
        countEl.textContent = list.length ? list.length + " SONUÇ" : "SONUÇ YOK";
        $("[data-food-sheet-results]", el).innerHTML = list
            .map(function (p) {
                return (
                    '<li><button class="food-sheet-result" type="button" data-action="food-sheet-select" data-product="' +
                    esc(p.id) +
                    '"><span class="food-sheet-result-main"><span class="food-sheet-result-name">' +
                    esc(p.name) +
                    '</span><span class="food-sheet-result-sub">' +
                    U.formatNumber(p.calories, 0) +
                    " kcal / " +
                    (p.amount === 1 ? "" : U.formatNumber(p.amount, 0) + " ") +
                    esc(p.unit) +
                    "</span>" +
                    (typeof p.protein === "number"
                        ? '<span class="food-sheet-result-macros">P ' +
                          U.formatNumber(p.protein, 1) +
                          " · K " +
                          U.formatNumber(p.carbs, 1) +
                          " · Y " +
                          U.formatNumber(p.fat, 1) +
                          " · Ş " +
                          U.formatNumber(typeof p.sugar === "number" ? p.sugar : 0, 1) +
                          " g</span>"
                        : "") +
                    '</span><svg class="food-sheet-result-chevron icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-arrow-right-01"></use></svg></button></li>'
                );
            })
            .join("");
        manualBtn.hidden = false;
        manualBtn.innerHTML =
            '<svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-add-01"></use></svg><span class="button-label">“' + esc(query) + "” yemeğini elle ekle</span>";
    }

    function showFoodSheetStep(name) {
        var el = ensureFoodSheet();
        $$("[data-food-sheet-step]", el).forEach(function (stepEl) {
            stepEl.hidden = stepEl.getAttribute("data-food-sheet-step") !== name;
        });
    }

    function openFoodSheetPanel() {
        var el = ensureFoodSheet();
        if (el.hidden) {
            foodSheet.opener = document.activeElement;
        }
        clearErrors(el);
        el.hidden = false;
        return el;
    }

    function openFoodSheetForAdd(card) {
        foodSheet.card = card;
        foodSheet.row = null;
        foodSheet.manual = false;
        foodSheet.product = null;
        var el = openFoodSheetPanel();
        showFoodSheetStep("search");
        var input = $("[data-food-sheet-search]", el);
        input.value = "";
        renderFoodSheetResults();
        input.focus();
    }

    function openFoodSheetForRow(row) {
        var card = row.closest(".meal-card");
        var product = findProductById(row.getAttribute("data-product"));
        foodSheet.card = card;
        foodSheet.row = row;
        if (product) {
            foodSheet.manual = false;
            foodSheet.product = product;
            var amt = Number($('[data-field="foodAmount"]', row).value);
            foodSheet.amount = amt > 0 ? amt : product.amount;
        } else {
            foodSheet.manual = true;
            foodSheet.product = null;
            foodSheet.manualName = $('[data-field="food"]', row).value.trim();
            var kcalVal = $('[data-field="foodCalories"]', row).value.trim();
            foodSheet.manualCalories = kcalVal === "" || !isFinite(Number(kcalVal)) ? null : Number(kcalVal);
        }
        var el = openFoodSheetPanel();
        showFoodSheetStep("amount");
        renderFoodSheetAmountStep();
        $(".food-sheet-panel", el).focus();
    }

    function backToFoodSheetSearch() {
        foodSheet.row = null;
        foodSheet.manual = false;
        foodSheet.product = null;
        showFoodSheetStep("search");
        renderFoodSheetResults();
        $("[data-food-sheet-search]", ensureFoodSheet()).focus();
    }

    // "Ekle ve yenisini ekle": panel açık kalır, arama adımına boş olarak döner.
    function resetFoodSheetToSearch() {
        foodSheet.row = null;
        foodSheet.manual = false;
        foodSheet.product = null;
        showFoodSheetStep("search");
        var input = $("[data-food-sheet-search]", ensureFoodSheet());
        input.value = "";
        renderFoodSheetResults();
        input.focus();
    }

    function closeFoodSheet() {
        if (!foodSheet.el || foodSheet.el.hidden) {
            return;
        }
        foodSheet.el.hidden = true;
        var opener = foodSheet.opener;
        var card = foodSheet.card;
        foodSheet.card = null;
        foodSheet.row = null;
        foodSheet.opener = null;
        // Odak panelden önce bulunduğu yere döner; o öğe kaldırıldıysa öğünün "Yemek ekle" düğmesine.
        if (opener && document.body.contains(opener) && opener.offsetParent !== null) {
            opener.focus();
        } else if (card && document.body.contains(card)) {
            var addBtn = $('[data-action="food-add"]', card);
            if (addBtn && addBtn.offsetParent !== null) {
                addBtn.focus();
            }
        }
    }

    function renderFoodSheetChips() {
        var el = ensureFoodSheet();
        var p = foodSheet.product;
        if (!p) {
            return;
        }
        var values = p.unit === "adet" ? [1, 2, 3] : [50, 100, 150];
        $("[data-food-sheet-chips]", el).innerHTML = values
            .map(function (v) {
                var active = Number(foodSheet.amount) === v;
                return (
                    '<button class="food-sheet-chip' +
                    (active ? " food-sheet-chip--active" : "") +
                    '" type="button" data-action="food-sheet-chip" data-value="' +
                    v +
                    '" aria-pressed="' +
                    (active ? "true" : "false") +
                    '">' +
                    U.formatNumber(v, 0) +
                    " " +
                    esc(p.unit) +
                    "</button>"
                );
            })
            .join("");
    }

    function updateFoodSheetPreview() {
        var el = ensureFoodSheet();
        var p = foodSheet.product;
        if (!p) {
            return;
        }
        var amt = Number(foodSheet.amount) || 0;
        var kcal = amt > 0 ? (p.calories * amt) / p.amount : 0;
        $("[data-food-sheet-preview-kcal]", el).textContent = U.formatNumber(Math.round(kcal), 0);
        var hasMacros = typeof p.protein === "number";
        $("[data-food-sheet-preview-macros]", el).hidden = !hasMacros;
        if (hasMacros) {
            var factor = amt / p.amount;
            $("[data-food-sheet-preview-protein]", el).textContent = gramText(p.protein * factor);
            $("[data-food-sheet-preview-carbs]", el).textContent = gramText(p.carbs * factor);
            $("[data-food-sheet-preview-fat]", el).textContent = gramText(p.fat * factor);
            $("[data-food-sheet-preview-sugar]", el).textContent = gramText((typeof p.sugar === "number" ? p.sugar : 0) * factor);
        }
    }

    function renderFoodSheetAmountStep() {
        var el = ensureFoodSheet();
        var mealTitle = $(".meal-card-title", foodSheet.card).textContent;
        $("[data-food-sheet-item-sub]", el).textContent = (foodSheet.row ? "Düzenleniyor: " : "Ekleniyor: ") + mealTitle;
        $('[data-action="food-sheet-back"]', el).hidden = !!foodSheet.row;
        $("[data-food-sheet-delete]", el).hidden = !foodSheet.row;
        $("[data-food-sheet-add-again]", el).hidden = !!foodSheet.row;
        $("[data-food-sheet-submit-label]", el).textContent = foodSheet.row ? "Güncelle" : "Ekle";

        var amountBox = $("[data-food-sheet-amount-box]", el);
        var manualBox = $("[data-food-sheet-manual-box]", el);
        if (foodSheet.manual) {
            amountBox.hidden = true;
            manualBox.hidden = false;
            $("[data-food-sheet-item-name]", el).textContent = "Elle eklenen yemek";
            $("[data-food-sheet-manual-name]", el).value = foodSheet.manualName || "";
            $("[data-food-sheet-manual-calories]", el).value = numberToInput(foodSheet.manualCalories);
            if (!foodSheet.row) {
                // Ad aramadan geldiği için bir sonraki boş alan kcal'dir.
                $("[data-food-sheet-manual-calories]", el).focus();
            }
        } else {
            amountBox.hidden = false;
            manualBox.hidden = true;
            var p = foodSheet.product;
            $("[data-food-sheet-item-name]", el).textContent = p.name;
            $("[data-food-sheet-unit]", el).textContent = p.unit;
            $("[data-food-sheet-amount]", el).value = amountText(foodSheet.amount);
            renderFoodSheetChips();
            updateFoodSheetPreview();
        }
    }

    function setFoodSheetAmount(n) {
        foodSheet.amount = n;
        $("[data-food-sheet-amount]", ensureFoodSheet()).value = amountText(n);
        renderFoodSheetChips();
        updateFoodSheetPreview();
    }

    // Sayaç adımı: "adet" için 1, gram/ml için 10; en az 1.
    function stepFoodSheetAmount(dir) {
        var p = foodSheet.product;
        if (!p) {
            return;
        }
        var step = p.unit === "adet" ? 1 : 10;
        setFoodSheetAmount(clamp((Number(foodSheet.amount) || 0) + dir * step, 1, SPEC.foodAmount[1]));
    }

    function deleteFoodSheetRow() {
        var row = foodSheet.row;
        var card = foodSheet.card;
        if (!row) {
            return;
        }
        confirmAction({
            title: "Yemek silinsin mi?",
            message: "Bu yemek öğünden kaldırılacak.",
            confirmLabel: "Sil",
        }).then(function (yes) {
            if (!yes) {
                return;
            }
            row.remove();
            // Liste hiç satırsız kalmasın (masaüstündeki sabit ilk satır yapısı korunur).
            if (!$(".meal-card-foods-item", card)) {
                writeFoods(card, []);
            }
            onDailyEdit();
            closeFoodSheet();
        });
    }

    function submitFoodSheet(again) {
        var el = ensureFoodSheet();
        var card = foodSheet.card;
        var row = foodSheet.row;
        if (!card) {
            return;
        }
        if (foodSheet.manual) {
            var nameInput = $("[data-food-sheet-manual-name]", el);
            var name = nameInput.value.trim();
            if (!name) {
                setFieldError(nameInput, "Yemek adını yazın.");
                nameInput.focus();
                return;
            }
            setFieldError(nameInput, "");
            var calInput = $("[data-food-sheet-manual-calories]", el);
            var kcal = readNumber(calInput, SPEC.mealCalories, true, true);
            if (kcal.error) {
                calInput.focus();
                return;
            }
            if (row) {
                unlinkProduct(row);
                mealField(row, "food").value = name;
                mealField(row, "foodCalories").value = String(kcal.value);
            } else {
                addFoodRow(card, { name: name, calories: kcal.value });
            }
        } else {
            var p = foodSheet.product;
            var amount = Number(foodSheet.amount);
            if (!(amount > 0) || amount > SPEC.foodAmount[1]) {
                toast("Miktar 0'dan büyük ve en fazla " + U.formatNumber(SPEC.foodAmount[1], 0) + " olmalı.", "error");
                $("[data-food-sheet-amount]", el).focus();
                return;
            }
            if (row) {
                linkProduct(row, p);
                mealField(row, "foodAmount").value = String(amount);
                recalcFoodCalories(row);
            } else {
                addFoodRow(card, {
                    name: p.name,
                    calories: Math.round((p.calories * amount) / p.amount),
                    product: p.id,
                    amount: amount,
                    unit: p.unit,
                });
            }
        }
        onDailyEdit();
        if (again && !row) {
            resetFoodSheetToSearch();
        } else {
            closeFoodSheet();
        }
    }

    function ensureEditSheet() {
        if (editSheet.el) {
            return editSheet.el;
        }
        var el = document.createElement("div");
        el.className = "row-menu row-edit-sheet";
        el.hidden = true;
        el.innerHTML =
            '<form class="row-menu-panel" role="dialog" aria-modal="true" aria-label="Kaydı düzenle" tabindex="-1" novalidate>' +
            '<p class="row-menu-title">Kaydı düzenle</p>' +
            '<label class="field"><span class="field-label">Tarih</span><input class="field-input" type="date" name="date" /></label>' +
            '<label class="field"><span class="field-label">Kilo (kg)</span><input class="field-input" type="number" name="weight" min="' +
            SPEC.weight[0] +
            '" max="' +
            SPEC.weight[1] +
            '" step="0.1" inputmode="decimal" placeholder="0,0" /></label>' +
            '<div class="row-edit-sheet-actions">' +
            '<button class="button button--primary" type="submit"><span class="button-label">Güncelle</span></button>' +
            '<button class="button button--secondary" type="button" data-edit-sheet-cancel><span class="button-label">Vazgeç</span></button>' +
            "</div></form>";
        document.body.appendChild(el);
        var form = $("form", el);
        enhanceDate(form.elements.date);
        form.addEventListener("submit", function (e) {
            e.preventDefault();
            submitEditSheet();
        });
        $("[data-edit-sheet-cancel]", el).addEventListener("click", closeEditSheet);
        // Panelin dışına dokunmak yalnızca değişiklik yoksa kapatır; yazılmış bir değer yanlışlıkla kaybolmasın.
        el.addEventListener("click", function (e) {
            if (e.target === el && !editSheetChanged()) {
                closeEditSheet();
            }
        });
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && !el.hidden && !controls.open) {
                closeEditSheet();
            }
        });
        window.addEventListener("resize", function () {
            if (window.innerWidth > 880) {
                closeEditSheet();
            }
        });
        editSheet.el = el;
        editSheet.form = form;
        return el;
    }

    function editSheetChanged() {
        if (!editSheet.form || !editSheet.initial) {
            return false;
        }
        return (
            editSheet.form.elements.date.value !== editSheet.initial.date ||
            editSheet.form.elements.weight.value.trim() !== editSheet.initial.weight
        );
    }

    function openEditSheet(kind, id) {
        var rec = S.get()[KINDS[kind].list].filter(function (r) {
            return r.id === id;
        })[0];
        if (!rec || rec.locked === true) {
            return;
        }
        var el = ensureEditSheet();
        var form = editSheet.form;
        clearErrors(form);
        form.elements.date.max = U.today();
        form.elements.date.value = rec.date;
        form.elements.weight.value = numberToInput(rec.weight);
        editSheet.kind = kind;
        editSheet.id = id;
        editSheet.note = rec.note || "";
        editSheet.initial = { date: form.elements.date.value, weight: form.elements.weight.value.trim() };
        el.hidden = false;
        $(".row-menu-panel", el).focus();
    }

    function closeEditSheet() {
        if (!editSheet.el || editSheet.el.hidden) {
            return;
        }
        if (controls.open) {
            closeControl();
        }
        editSheet.el.hidden = true;
        editSheet.id = null;
        editSheet.initial = null;
    }

    function submitEditSheet() {
        var form = editSheet.form;
        var cfg = KINDS[editSheet.kind];
        clearErrors(form);
        var dateInput = form.elements.date;
        if (!U.isDateString(dateInput.value)) {
            setFieldError(dateInput, "Geçerli bir tarih seçin.");
            return;
        }
        if (dateInput.value > U.today()) {
            setFieldError(dateInput, "Gelecek tarihli kayıt eklenemez.");
            return;
        }
        var w = readNumber(form.elements.weight, cfg.numeric.weight, true, true);
        if (w.error) {
            return;
        }
        var res = cfg.save({ id: editSheet.id, date: dateInput.value, weight: w.value, note: editSheet.note });
        if (report(res, "Kayıt güncellendi.")) {
            closeEditSheet();
        }
    }

    function actionButtons(kind, id, editLabel, locked) {
        if (locked) {
            return "";
        }
        var editIcon = '<svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-edit-02"></use></svg>';
        var deleteIcon = '<svg class="button-icon button-icon--danger icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-delete-02"></use></svg>';
        return (
            '<button class="button button--secondary button--icon button--small" type="button" data-action="' +
            kind +
            '-edit" data-id="' +
            esc(id) +
            '" aria-label="' +
            (editLabel || "Düzenle") +
            '">' +
            editIcon +
            "</button>" +
            '<button class="button button--secondary button--icon button--small" type="button" data-action="' +
            kind +
            '-delete" data-id="' +
            esc(id) +
            '" aria-label="Sil">' +
            deleteIcon +
            "</button>"
        );
    }
    function num(v, digits) {
        return v === null || v === undefined ? "—" : U.formatNumber(v, digits);
    }

    function renderWeightPage() {
        var data = S.get();
        var p = data.profile;
        var cur = C.latestWeight(data);
        var mode = data.goals.mode;
        var gp = C.goalProgress(data);
        setText("wCurrent", cur ? kg(cur.weight) : "—");
        setText("wStart", kg(p.startWeight));
        setText("wTarget", kg(p.targetWeight));
        // Kartlar hedef türüne göre: zayıflamada verilen, kilo almada alınan, korumada başlangıca göre değişim.
        setText("wLostLabel", mode === "gain" ? "Toplam Alınan" : mode === "maintain" ? "Toplam Değişim" : "Toplam Verilen");
        var moved = cur ? (mode === "gain" ? cur.weight - p.startWeight : p.startWeight - cur.weight) : null;
        setText(
            "wLost",
            !cur
                ? "—"
                : mode === "maintain"
                  ? U.formatSigned(cur.weight - p.startWeight, 1, "kg")
                  : moved >= 0
                    ? kg(moved)
                    : U.formatSigned(moved, 1, "kg"),
        );
        setText(
            "wRemaining",
            !gp
                ? "—"
                : gp.remaining > 0
                  ? kg(gp.remaining) + (mode === "maintain" ? " aralık dışı" : "")
                  : mode === "maintain"
                    ? "Kilonu koruyorsun"
                    : "Hedefe ulaşıldı",
        );

        // Kilo kayıtları
        if (!data.weights.length) {
            setHtml("weightRows", emptyState("Henüz kilo kaydı yok", "İlk ölçümünü yukarıdaki formdan ekleyebilirsin."));
        } else {
            var rows = data.weights
                .map(function (r, i) {
                    var d = i > 0 ? r.weight - data.weights[i - 1].weight : null;
                    return (
                        "<tr><td>" +
                        U.formatDate(r.date, "short") +
                        '</td><td class="data-table-cell data-table-cell--numeric">' +
                        kg(r.weight) +
                        "</td>" +
                        '<td class="data-table-cell data-table-cell--numeric' +
                        (d === null || d === 0 ? "" : d < 0 ? " data-table-cell--positive" : " data-table-cell--warning") +
                        '">' +
                        (d === null ? "—" : U.formatSigned(d, 1, "kg")) +
                        "</td>" +
                        '<td class="data-table-cell data-table-cell--note">' +
                        esc(r.note) +
                        '</td><td class="data-table-cell data-table-cell--actions">' +
                        actionButtons("weight", r.id, undefined, r.locked === true) +
                        rowMenuToggle("weight", r.id, r.locked === true) +
                        "</td></tr>"
                    );
                })
                .reverse()
                .join("");
            setHtml(
                "weightRows",
                '<table class="data-table"><thead><tr><th>Tarih</th><th class="data-table-cell data-table-cell--numeric">Kilo</th><th class="data-table-cell data-table-cell--numeric">Değişim</th><th>Not</th><th></th></tr></thead><tbody>' +
                    rows +
                    "</tbody></table>",
            );
        }
    }

    // Gönder düğmesinin soldaki simgesi: Ekle için artı, Güncelle için yenile simgesi.
    function setSubmitIcon(form, iconClass) {
        var icon = $('button[type="submit"] .button-icon', form);
        if (icon) {
            setIcon(icon, "button-icon", iconClass);
        }
    }

    function resetEntryForm(kind) {
        var form = $('[data-form="' + kind + '"]');
        form.reset();
        form.elements.date.value = U.today();
        form.elements.date.max = U.today();
        ui.edit[kind] = null;
        clearErrors(form);
        $("[data-submit-label]", form).textContent = "Ekle";
        setSubmitIcon(form, "hi-add-01");
        $('[data-action="' + kind + '-cancel"]', form).hidden = true;
    }

    function startEdit(kind, id) {
        var rec = S.get()[KINDS[kind].list].filter(function (r) {
            return r.id === id;
        })[0];
        if (!rec) {
            return;
        }
        var form = $('[data-form="' + kind + '"]');
        clearErrors(form);
        ui.edit[kind] = id;
        form.elements.date.value = rec.date;
        Object.keys(KINDS[kind].numeric).forEach(function (k) {
            form.elements[k].value = numberToInput(rec[k]);
        });
        KINDS[kind].text.forEach(function (k) {
            form.elements[k].value = rec[k] || "";
        });
        $("[data-submit-label]", form).textContent = "Güncelle";
        setSubmitIcon(form, "hi-refresh");
        $('[data-action="' + kind + '-cancel"]', form).hidden = false;
        // Düzenlemede asıl değişen alan kilo olduğu için odak doğrudan kilo alanına gelir.
        form.elements.weight.focus();
    }

    function submitRecord(kind) {
        var cfg = KINDS[kind];
        var form = $('[data-form="' + kind + '"]');
        clearErrors(form);
        var dateInput = form.elements.date;
        if (!U.isDateString(dateInput.value)) {
            setFieldError(dateInput, "Geçerli bir tarih seçin.");
            return;
        }
        if (dateInput.value > U.today()) {
            setFieldError(dateInput, "Gelecek tarihli kayıt eklenemez.");
            return;
        }
        var rec = { id: ui.edit[kind] || undefined, date: dateInput.value };
        var ok = true,
            any = false;
        Object.keys(cfg.numeric).forEach(function (k) {
            var r = readNumber(form.elements[k], cfg.numeric[k], true, cfg.required.indexOf(k) >= 0);
            if (r.error) {
                ok = false;
            }
            rec[k] = r.value;
            if (r.value !== null) {
                any = true;
            }
        });
        cfg.text.forEach(function (k) {
            rec[k] = form.elements[k].value.trim();
        });
        if (ok && cfg.anyOf && !any) {
            toast("En az bir değer girin.", "error");
            ok = false;
        }
        if (!ok) {
            return;
        }
        var wasEdit = !!rec.id;
        var res = cfg.save(rec);
        var message = wasEdit ? "Kayıt güncellendi." : res.replaced ? "Bu tarihteki kayıt güncellendi." : "Kayıt eklendi.";
        if (report(res, message)) {
            resetEntryForm(kind);
        }
    }

    function deleteRecord(kind, id) {
        confirmAction({
            title: "Kayıt silinsin mi?",
            message: "Bu kayıt kalıcı olarak silinecek. Bu işlem geri alınamaz.",
            confirmLabel: "Sil",
        }).then(function (yes) {
            if (!yes) {
                return;
            }
            if (report(S.deleteRecord(KINDS[kind].list, id), "Kayıt silindi.") && ui.edit[kind] === id) {
                resetEntryForm(kind);
            }
        });
    }

    /* ----------------------------------------------------------------------
       Yemek veritabanı (Ayarlar)
    ---------------------------------------------------------------------- */
    function buildProductCategories() {
        var select = $("[data-food-category]");
        var seen = {};
        Fd.forEach(function (p) {
            if (p.category && !seen[p.category]) {
                seen[p.category] = true;
                select.insertAdjacentHTML("beforeend", '<option value="' + esc(p.category) + '">' + esc(p.category) + "</option>");
            }
        });
    }

    function resetProductFilter() {
        ui.productFilter = { query: "", category: "" };
        $("[data-food-search]").value = "";
        $("[data-food-category]").value = "";
    }

    function renderProducts() {
        if (!Fd.length) {
            setText("productCount", "");
            setHtml("productRows", emptyState("Henüz ürün yok", "Yemek listesi şu an boş."));
            return;
        }
        var plan = searchPlan(ui.productFilter.query);
        var category = ui.productFilter.category;
        var list = Fd.filter(function (p, i) {
            return (!category || p.category === category) && (!plan || foodSearchTier(i, plan) >= 0);
        });
        setText("productCount", list.length + " / " + Fd.length + " yemek");
        if (!list.length) {
            setHtml("productRows", emptyState("Sonuç bulunamadı", "Aramayı veya kategoriyi değiştirmeyi dene."));
            return;
        }
        var rows = list
            .map(function (p) {
                return (
                    "<tr><td>" +
                    esc(p.name) +
                    '</td><td class="data-table-cell data-table-cell--numeric">' +
                    U.formatNumber(p.amount, 0) +
                    " " +
                    esc(p.unit) +
                    '</td><td class="data-table-cell data-table-cell--numeric">' +
                    U.formatNumber(p.calories, 0) +
                    ' kcal</td><td class="data-table-cell data-table-cell--numeric">' +
                    U.formatNumber(p.protein, 1) +
                    ' g</td><td class="data-table-cell data-table-cell--numeric">' +
                    U.formatNumber(p.carbs, 1) +
                    ' g</td><td class="data-table-cell data-table-cell--numeric">' +
                    U.formatNumber(p.fat, 1) +
                    ' g</td><td class="data-table-cell data-table-cell--numeric">' +
                    U.formatNumber(p.sugar, 1) +
                    " g</td></tr>"
                );
            })
            .join("");
        setHtml(
            "productRows",
            '<table class="data-table"><thead><tr><th>Ürün</th><th class="data-table-cell data-table-cell--numeric">Miktar</th><th class="data-table-cell data-table-cell--numeric">Kalori</th><th class="data-table-cell data-table-cell--numeric">Protein</th><th class="data-table-cell data-table-cell--numeric">Karbonhidrat</th><th class="data-table-cell data-table-cell--numeric">Yağ</th><th class="data-table-cell data-table-cell--numeric">Şeker</th></tr></thead><tbody>' +
                rows +
                "</tbody></table>",
        );
    }

    /* ----------------------------------------------------------------------
       4. Raporlar
    ---------------------------------------------------------------------- */
    // Aralık türünden (7d / 30d / 3m / 6m / custom) başlangıç-bitiş üretir; geçersizse null. Rapor sayfası ve PDF penceresi ortak kullanır.
    function rangeFor(kind, customStart, customEnd) {
        var today = U.today();
        if (kind === "7d") {
            return { start: U.addDays(today, -6), end: today };
        }
        if (kind === "30d") {
            return { start: U.addDays(today, -29), end: today };
        }
        if (kind === "3m") {
            return { start: U.addDays(U.addMonths(today, -3), 1), end: today };
        }
        if (kind === "6m") {
            return { start: U.addDays(U.addMonths(today, -6), 1), end: today };
        }
        if (U.isDateString(customStart) && U.isDateString(customEnd) && customStart <= customEnd) {
            return { start: customStart, end: customEnd };
        }
        return null;
    }
    function getReportRange() {
        return rangeFor(ui.reportRange, ui.customStart, ui.customEnd);
    }

    // Haftalık kalori dengesinin aralığı: her zaman geçen haftanın Pazartesi'sinden bugüne (son 2 hafta).
    // Seçili rapor aralığından (7 gün / 30 gün / özel) etkilenmez.
    function getBalanceRange() {
        var today = U.today();
        return { start: U.startOfWeek(U.addDays(today, -7)), end: today };
    }

    function ratio(count, total) {
        return total ? count + " / " + total + " gün" : "—";
    }

    function renderReports() {
        var data = S.get();
        renderSegmented("reports", ui.reportRange);
        $("[data-custom-range]").hidden = ui.reportRange !== "custom";
        $("[data-report-start]").value = ui.customStart;
        $("[data-report-end]").value = ui.customEnd;

        var range = getReportRange();
        var ids = {
            rWeight: "weight",
            rNutrition: "nutrition",
            rMacros: "macros",
            rCalorieBalance: "calorieBalance",
            rWater: "water",
            rCoffee: "coffee",
            rScores: "scores",
        };
        if (!range) {
            setText("reportRangeText", "Başlangıç tarihi bitiş tarihinden sonra olamaz.");
            Object.keys(ids).forEach(function (k) {
                statList(k, []);
            });
            ["rWeight", "rCalories", "rMacros", "rWater", "rCoffee", "rMilk", "rScores"].forEach(function (c) {
                chartEl(c).innerHTML = Ch.empty("Geçerli bir tarih aralığı seçin.");
            });
            // Haftalık kalori dengesi seçili rapor aralığından bağımsızdır: geçersiz aralıkta da gösterilir.
            reportCalorieBalance(data, getBalanceRange());
            return;
        }
        setText(
            "reportRangeText",
            U.formatDate(range.start, "short") +
                " – " +
                U.formatDate(range.end, "short") +
                " arasındaki gerçek kayıtlar. Kaydı olmayan günler hesaba katılmaz.",
        );
        var col = C.collect(data, range.start, range.end);
        reportWeight(data, range, col);
        reportNutrition(data, col);
        reportMacros(col);
        reportCalorieBalance(data, getBalanceRange());
        reportWater(data, col);
        reportCoffee(col);
        reportScores(col);
    }

    // Fark metni: pozitif = açık (hedeften az alındı), negatif = fazla (hedeften çok alındı), 0 = tam hedefte.
    function balanceText(v) {
        return U.formatSigned(Math.round(v), 0, "kcal") + (v > 0 ? " açık" : v < 0 ? " fazla" : "");
    }
    // Devrik tablo için kısa biçim: birim satır etiketinde olduğu için "kcal" yazılmaz.
    function balanceCompact(v) {
        return U.formatSigned(Math.round(v), 0) + (v > 0 ? " açık" : v < 0 ? " fazla" : "");
    }
    // "7–13 Ara" (aynı ay) ya da "30 Kas–6 Ara"; yıl yazılmaz.
    function weekLabel(ws) {
        var we = U.addDays(ws, 6);
        var sameMonth = U.parseDate(ws).getMonth() === U.parseDate(we).getMonth();
        var e = U.formatDate(we, "day");
        return sameMonth ? U.parseDate(ws).getDate() + "–" + e : U.formatDate(ws, "day") + "–" + e;
    }
    function balanceTone(v) {
        return v > 0 ? "positive" : v < 0 ? "warning" : "";
    }

    // Haftalık kalori dengesi: Pazartesi-Pazar haftalarına göre hedef kalori ile alınan kalori arasındaki fark.
    // Rapor aralığından bağımsızdır; aralık getBalanceRange() ile (son 2 hafta) belirlenir.
    // Günün bitmesi beklenmez: bugün dahil, o ana kadar girilmiş kalori neyse (1 kcal bile olsa) o kullanılır.
    // Hiç kalori girilmemiş gün 0 kcal alınmış sayılıp hesaba katılır (belki hiç yenmedi, belki unutuldu — ayırt
    // edilemez), ama "kayıtsız gün" olarak ayrıca işaretlenir. Hesap, verinin oluşturulma (hesabın açıldığı) tarihinden
    // öncesini kapsamaz. Hedef, mevcut güncel günlük hedeftir (geçmiş tarihler için o günkü kiloya göre yeniden
    // hesaplanmaz — Beslenme Raporu'ndaki kalori grafiğiyle aynı yaklaşım).
    function reportCalorieBalance(data, range) {
        var goal = C.dailyCalorieGoal(data).value;
        if (goal === null) {
            statList("rCalorieBalance", []);
            setHtml("calorieBalanceRows", emptyState("Veri yok", "Önce Ayarlar sayfasından günlük kalori hedefini belirle."));
            return;
        }
        // Hesabın açılış tarihinden önceki günler (henüz kullanılmayan dönem) "kayıtsız gün" sayılmaz, hiç değerlendirilmez.
        // createdAt, verinin ilk oluşturulduğu andır (sıfırlama / yeniden oluşturma sonrası yeni olabilir); bundan önceki
        // tarihe ait gerçek bir kayıt varsa (boş günler saklanmaz) o gün de kullanılmış sayılır, başlangıç ona çekilir.
        var accountStart = typeof data.createdAt === "string" ? data.createdAt.slice(0, 10) : null;
        Object.keys(data.days || {}).forEach(function (k) {
            if (U.isDateString(k) && (accountStart === null || k < accountStart)) {
                accountStart = k;
            }
        });
        var start = accountStart && accountStart > range.start ? accountStart : range.start;
        if (start > range.end) {
            statList("rCalorieBalance", []);
            setHtml("calorieBalanceRows", emptyState("Veri yok", "Hesabın oluşturulma tarihi bugünden sonra görünüyor."));
            return;
        }

        // Aralıktaki her günü (bugün dahil, kaydı olsun olmasın) Pazartesi-Pazar haftasına göre grupla.
        var weeks = {};
        var order = [];
        for (var d = start; d <= range.end; d = U.addDays(d, 1)) {
            var day = data.days[d];
            var totals = day ? C.dayTotals(day) : { calories: null };
            var noEntry = totals.calories === null;
            var consumed = noEntry ? 0 : totals.calories;
            var ws = U.startOfWeek(d);
            if (!weeks[ws]) {
                weeks[ws] = { diffSum: 0, days: 0, noEntryDays: 0 };
                order.push(ws);
            }
            weeks[ws].diffSum += goal - consumed;
            weeks[ws].days += 1;
            if (noEntry) {
                weeks[ws].noEntryDays += 1;
            }
        }
        order.sort();
        // Yalnızca en son 2 hafta gösterilir: 3. hafta geldiğinde en eski hafta tablodan (ve özetten) düşer.
        order = order.slice(-2);

        var totalDiff = 0,
            totalDays = 0,
            totalNoEntry = 0;
        order.forEach(function (ws) {
            totalDiff += weeks[ws].diffSum;
            totalDays += weeks[ws].days;
            totalNoEntry += weeks[ws].noEntryDays;
        });

        var stats = [
            { label: "Toplam fark", value: balanceText(totalDiff), tone: balanceTone(totalDiff) },
            { label: "Günlük ortalama fark", value: balanceText(totalDiff / totalDays), tone: balanceTone(totalDiff / totalDays) },
            { label: "Değerlendirilen gün sayısı", value: String(totalDays) },
        ];
        if (totalNoEntry > 0) {
            stats.push({ label: "Kayıtsız gün sayısı", value: totalNoEntry + " (0 kcal kabul edildi)", tone: "warning" });
        }
        statList("rCalorieBalance", stats);

        // Devrik tablo: satırlar ölçüt, sütunlar haftalar (en yeni hafta solda). En fazla 2 hafta olduğu için
        // 3 sütunla sınırlı kalır; mobilde yatay kaydırma gerekmez.
        var cols = order.slice().reverse();
        var head =
            "<th></th>" +
            cols
                .map(function (ws) {
                    return (
                        '<th class="data-table-cell data-table-cell--numeric">' +
                        weekLabel(ws) +
                        "</th>"
                    );
                })
                .join("");
        function cell(text, tone) {
            return '<td class="data-table-cell data-table-cell--numeric' + (tone ? " data-table-cell--" + tone : "") + '">' + text + "</td>";
        }
        function row(label, fn) {
            return '<tr><td class="data-table-cell--rowlabel">' + label + "</td>" + cols.map(fn).join("") + "</tr>";
        }
        var rows =
            row("Gün", function (ws) {
                return cell(weeks[ws].days + " / 7");
            }) +
            row("Kayıtsız gün", function (ws) {
                var n = weeks[ws].noEntryDays;
                return cell(n > 0 ? String(n) : "—", n > 0 ? "warning" : "");
            }) +
            row("Toplam fark (kcal)", function (ws) {
                var v = weeks[ws].diffSum;
                return cell(balanceCompact(v), v === 0 ? "" : v > 0 ? "positive" : "warning");
            }) +
            row("Günlük ort. (kcal)", function (ws) {
                var v = weeks[ws].diffSum / weeks[ws].days;
                return cell(balanceCompact(v), v === 0 ? "" : v > 0 ? "positive" : "warning");
            });
        setHtml("calorieBalanceRows", '<table class="data-table data-table--compare"><thead><tr>' + head + "</tr></thead><tbody>" + rows + "</tbody></table>");
    }

    function reportWeight(data, range, col) {
        var p = data.profile,
            ws = col.weights,
            cur = ws.length ? ws[ws.length - 1] : null,
            gp = C.goalProgress(data, cur);
        var gainMode = data.goals.mode === "gain";
        var maintainMode = data.goals.mode === "maintain";
        var totalLoss = cur ? (gainMode ? cur.weight - p.startWeight : p.startWeight - cur.weight) : null;
        statList("rWeight", [
            { label: "Başlangıç kilosu", value: kg(p.startWeight) },
            { label: "Güncel kilo", value: cur ? kg(cur.weight) : "—" },
            maintainMode
                ? {
                      label: "Başlangıca göre değişim",
                      value: cur ? U.formatSigned(cur.weight - p.startWeight, 1, "kg") : "—",
                      tone: !cur ? "" : Math.abs(cur.weight - p.startWeight) <= 1 ? "positive" : "warning",
                  }
                : {
                      label: gainMode ? "Toplam kilo artışı" : "Toplam kilo kaybı",
                      value:
                          totalLoss === null
                              ? "—"
                              : totalLoss >= 0
                                ? kg(totalLoss)
                                : U.formatSigned(-totalLoss, 1, "kg") + (gainMode ? " azalış" : " artış"),
                      tone: totalLoss === null ? "" : totalLoss > 0 ? "positive" : totalLoss < 0 ? "warning" : "",
                  },
            { label: "Hedefe ulaşma yüzdesi", value: gp ? "%" + U.formatNumber(gp.percent, 0) : "—" },
        ]);
        Ch.line(chartEl("rWeight"), {
            series: [
                {
                    name: "Kilo",
                    color: "var(--color-primary)",
                    points: ws.map(function (r) {
                        return { date: r.date, y: r.weight };
                    }),
                },
            ],
            xDomain: [range.start, range.end],
            format: kg,
            emptyText: "Bu aralıkta kilo ölçümü yok.",
        });
    }

    function reportNutrition(data, col) {
        var calGoal = C.dailyCalorieGoal(data).value,
            cal = col.calories,
            mode = data.goals.mode;
        var avgCal = U.average(C.values(cal));
        // Hedef karşılama hedef türüne göre ve yalnızca tam kayıtlı günlerde (bitmiş, en az bir ana öğün girilmiş) değerlendirilir; bugünün kısmi kaydı hedefi yanlışlıkla karşılamış gibi görünür.
        var full = col.fullCalories;
        var fullDates = {};
        full.forEach(function (c) {
            fullDates[c.date] = true;
        });
        var met = full.filter(function (c) {
            return C.calorieGoalMet(mode, c.value, calGoal);
        }).length;
        statList("rNutrition", [
            { label: "Ortalama günlük kalori", value: avgCal === null ? "—" : U.formatNumber(avgCal, 0) + " kcal" },
            { label: "Kalori hedefi karşılanan günler (tam kayıtlı)", value: ratio(met, full.length) },
            { label: "Kayıtlı öğün sayısı", value: String(col.mealCount) },
            { label: "Kayıtlı ara öğün sayısı", value: String(col.snackCount) },
        ]);
        Ch.bars(chartEl("rCalories"), {
            items: cal,
            goal: calGoal,
            goalLabel: "Hedef " + U.formatNumber(calGoal, 0) + " kcal",
            color: "var(--color-primary)",
            warnColor: "var(--color-warning)",
            // Hedefin altında kalan ve tam sayılmayan gün (örn. bugün) uyarı sayılmaz; hedefi aşmak her zaman uyarıdır.
            isWarn: function (v, item) {
                return !C.calorieGoalMet(mode, v, calGoal) && (!!fullDates[item.date] || v > calGoal);
            },
            format: function (v) {
                return U.formatNumber(v, 0) + " kcal";
            },
            emptyText: "Bu aralıkta kalori kaydı yok.",
        });
    }

    // Makro raporu: günlük ortalama gram, kalori payına göre dağılım ve günlük değişim. Yalnızca veritabanından seçilen yemekler sayılır.
    // Şeker (sugar), karbonhidrat (carbs) içindeki bir alt değer olduğundan kalori dağılımı (P/K/Y) hesabına ayrıca dahil edilmez.
    // "Tatlı isteği" puanı (day.sweet) bu rapora katılmaz: o gram değil puandır, reportScores içinde gösterilir.
    function reportMacros(col) {
        var p = U.average(C.values(col.protein)),
            c = U.average(C.values(col.carbs)),
            f = U.average(C.values(col.fat)),
            s = U.average(C.values(col.sugar));
        var energy = p === null ? 0 : 4 * p + 4 * c + 9 * f;
        function gram(v) {
            return v === null ? "—" : U.formatNumber(v, 0) + " g";
        }
        function share(kcal) {
            return "%" + U.formatNumber((kcal / energy) * 100, 0);
        }
        var rows = [
            { label: "Günlük ortalama protein", value: gram(p) },
            { label: "Günlük ortalama karbonhidrat", value: gram(c) },
            { label: "Günlük ortalama yağ", value: gram(f) },
            { label: "Günlük ortalama şeker", value: gram(s) },
            {
                label: "Kalori dağılımı (P / K / Y)",
                value: energy > 0 ? share(4 * p) + " / " + share(4 * c) + " / " + share(9 * f) : "—",
            },
        ];
        if (col.macroMissing > 0) {
            rows.push({ label: "Makrosu hesaplanamayan yemek", value: String(col.macroMissing) });
        }
        statList("rMacros", rows);
        function points(list) {
            return list.map(function (x) {
                return { date: x.date, y: x.value };
            });
        }
        Ch.line(chartEl("rMacros"), {
            series: [
                { name: "Protein", color: "var(--color-primary)", points: points(col.protein) },
                { name: "Karbonhidrat", color: "var(--color-warning)", points: points(col.carbs) },
                { name: "Yağ", color: "var(--color-information)", points: points(col.fat) },
                { name: "Şeker", color: "var(--color-danger)", points: points(col.sugar) },
            ],
            format: function (v) {
                return U.formatNumber(v, 0) + " g";
            },
            emptyText: "Bu aralıkta makro verisi yok. Yemekleri veritabanından seçerek ekleyin.",
        });
    }

    function reportWater(data, col) {
        var avg = U.average(C.values(col.water));
        statList("rWater", [{ label: "Günlük ortalama", value: avg === null ? "—" : U.formatNumber(avg / 1000, 2) + " L" }]);
        Ch.bars(chartEl("rWater"), {
            items: col.water.map(function (w) {
                return { date: w.date, value: w.value / 1000 };
            }),
            goal: C.dailyWaterGoal(data).value,
            goalLabel: "Hedef " + U.formatNumber(C.dailyWaterGoal(data).value, 2) + " L",
            color: "var(--color-information)",
            format: function (v) {
                return U.formatNumber(v, 2) + " L";
            },
            emptyText: "Bu aralıkta su kaydı yok.",
        });
    }

    function reportCoffee(col) {
        var coffeeAvg = U.average(C.values(col.coffee));
        var milkAvg = U.average(C.values(col.milk));
        statList("rCoffee", [
            { label: "Günlük ortalama kahve", value: coffeeAvg === null ? "—" : U.formatNumber(coffeeAvg, 1) + " tatlı kaşığı" },
            { label: "Günlük ortalama süt", value: milkAvg === null ? "—" : U.formatNumber(milkAvg, 0) + " ml" },
        ]);
        Ch.bars(chartEl("rCoffee"), {
            items: col.coffee,
            color: "var(--color-warning)",
            format: function (v) {
                return U.formatNumber(v, 1) + " tatlı kaşığı";
            },
            emptyText: "Bu aralıkta kahve kaydı yok.",
        });
        Ch.bars(chartEl("rMilk"), {
            items: col.milk,
            color: "var(--color-primary)",
            format: function (v) {
                return U.formatNumber(v, 0) + " ml";
            },
            emptyText: "Bu aralıkta süt kaydı yok.",
        });
    }

    // Puan raporu: tatlı isteği ve açlık hissi (1-10 arası sübjektif puanlar). Şeker gramı (sugar) buraya katılmaz, makro raporuna (reportMacros) aittir.
    function reportScores(col) {
        var s = U.average(C.values(col.sweet)),
            h = U.average(C.values(col.hunger));
        statList("rScores", [
            { label: "Ortalama tatlı isteği", value: s === null ? "—" : U.formatNumber(s, 1) + " / 10" },
            { label: "Ortalama açlık hissi", value: h === null ? "—" : U.formatNumber(h, 1) + " / 10" },
        ]);
        Ch.line(chartEl("rScores"), {
            series: [
                {
                    name: "Tatlı isteği",
                    color: "var(--color-warning)",
                    points: col.sweet.map(function (x) {
                        return { date: x.date, y: x.value };
                    }),
                },
                {
                    name: "Açlık hissi",
                    color: "var(--color-primary)",
                    points: col.hunger.map(function (x) {
                        return { date: x.date, y: x.value };
                    }),
                },
            ],
            format: function (v) {
                return U.formatNumber(v, 0) + " / 10";
            },
            emptyText: "Bu aralıkta puan kaydı yok.",
        });
    }

    /* ----------------------------------------------------------------------
       5. Ayarlar
    ---------------------------------------------------------------------- */
    function renderSettings() {
        var d = S.get();
        var el = $('[data-form="settings"]').elements;
        clearErrors($('[data-form="settings"]'));
        el.name.value = d.profile.name;
        el.surname.value = d.profile.surname;
        el.age.value = numberToInput(d.profile.age);
        el.gender.value = d.profile.gender || "";
        el.activity.value = d.profile.activity || "";
        el.height.value = numberToInput(d.profile.height);
        el.startWeight.value = numberToInput(d.profile.startWeight);
        el.targetWeight.value = numberToInput(d.profile.targetWeight);
        el.goalMode.value = d.goals.mode || "";
        el.calorieSource.value = d.goals.calorieSource;
        el.months.value = numberToInput(d.goals.months);
        el.calories.value = numberToInput(d.goals.calories);
        el.waterSource.value = d.goals.waterSource;
        el.waterLiters.value = numberToInput(d.goals.waterLiters);
        updateGoalUi();
        el.theme.value = d.settings.theme;
        el.startPage.value = d.settings.startPage;
        renderProducts();
        renderTemplates();
    }

    function submitSettings() {
        var form = $('[data-form="settings"]');
        var el = form.elements;
        clearErrors(form);
        var ok = true;
        function n(name, spec) {
            var r = readNumber(el[name], spec, true, true);
            if (r.error) {
                ok = false;
            }
            return r.value;
        }
        var mode = el.goalMode.value;
        var source = el.calorieSource.value;
        var profile = {
            name: el.name.value.trim(),
            surname: el.surname.value.trim(),
            age: n("age", SPEC.profile.age),
            gender: el.gender.value,
            activity: el.activity.value,
            height: n("height", SPEC.profile.height),
            startWeight: n("startWeight", SPEC.profile.startWeight),
            targetWeight: null,
        };
        // Hedef kilo her hedef türünde sorulur; kilo korumada "korunacak kilo" anlamına gelir.
        profile.targetWeight = n("targetWeight", SPEC.profile.targetWeight);
        var goals = {
            mode: mode,
            calorieSource: source,
            months: n("months", SPEC.goals.months),
            calories: null,
            waterSource: el.waterSource.value,
            waterLiters: null,
            // Hedef süre bitişi: yalnızca süre (months) ya da hedef türü değişince bugüne sıfırlanır (bkz. Calc.nextGoalStartDate).
            startDate: null,
        };
        goals.startDate = C.nextGoalStartDate(S.get().goals, goals, U.today());
        if (goals.waterSource === "manual") {
            goals.waterLiters = n("waterLiters", SPEC.goals.waterLiters);
        }
        if (source === "manual") {
            goals.calories = n("calories", SPEC.goals.calories);
        }
        if (!mode) {
            setFieldError(el.goalMode, "Bu alan zorunlu.");
            ok = false;
        }
        if (!el.gender.value) {
            setFieldError(el.gender, "Bu alan zorunlu.");
            ok = false;
        }
        if (!el.activity.value) {
            setFieldError(el.activity, "Bu alan zorunlu.");
            ok = false;
        }
        if (ok && mode === "lose" && profile.targetWeight >= profile.startWeight) {
            setFieldError(el.targetWeight, "Zayıflamada hedef kilo başlangıç kilosundan düşük olmalı.");
            ok = false;
        }
        if (ok && mode === "gain" && profile.targetWeight <= profile.startWeight) {
            setFieldError(el.targetWeight, "Kilo almada hedef kilo başlangıç kilosundan yüksek olmalı.");
            ok = false;
        }
        if (ok && source === "auto" && profile.age < 18) {
            setFieldError(el.calorieSource, "18 yaş altında otomatik hesaplanmaz; Manuel'i seçin.");
            ok = false;
        }
        if (!ok) {
            toast("Lütfen işaretli alanları düzeltin.", "error");
            return;
        }
        var firstSetup = !S.isSetupComplete();
        var saved = report(
            S.saveSettings({
                profile: profile,
                goals: goals,
                theme: el.theme.value,
                startPage: el.startPage.value,
            }),
            "Ayarlar kaydedildi.",
        );
        // Ad-soyad değiştiyse sunucudaki profile eşitlenir (boşsa gönderilmez; hata uygulamayı etkilemez).
        if (saved && window.DiyetistanPresence) {
            window.DiyetistanPresence.syncName();
        }
        // İlk kurulum tamamlandıysa uygulama açılış sayfasıyla başlar.
        if (saved && firstSetup) {
            // Başlangıç kilosu mevcut kilodur; Kilo Takibi'nde henüz kayıt yoksa "Başlangıç" notuyla ilk kayıt olarak işlenir.
            if (!S.get().weights.length) {
                S.saveWeight({ date: U.today(), weight: profile.startWeight, note: "Başlangıç", locked: true });
            }
            var target = S.get().settings.startPage;
            if (window.location.hash === "#" + target) {
                showPage(target);
            } else {
                window.location.hash = target;
            }
        }
    }

    // Hedef türü ve kalori kaynağına göre alanları gösterir; önerilen günlük kaloriyi form değerlerinden anlık hesaplar.
    function updateGoalUi() {
        var el = $('[data-form="settings"]').elements;
        var mode = el.goalMode.value;
        var targetField = el.targetWeight.closest(".field");
        targetField.hidden = false;
        var targetLabel = targetField.querySelector(".field-label");
        if (targetLabel) {
            targetLabel.textContent = mode === "maintain" ? "Korunacak kilo (kg)" : "Hedef kilo (kg)";
        }
        el.calories.closest(".field").hidden = el.calorieSource.value !== "manual";
        el.waterLiters.closest(".field").hidden = el.waterSource.value !== "manual";
        var start = Number(el.startWeight.value);
        var cur = C.latestWeight(S.get());
        var water = C.suggestWater(cur ? cur.weight : start);
        setText(
            "waterSuggestion",
            water === null
                ? "Önerilen suyu görmek için başlangıç kilonu gir."
                : "Önerilen günlük su: " + U.formatNumber(water, 2) + " L (kilo başına yaklaşık 35 ml).",
        );
        var s = C.suggestCalories(
            {
                age: Number(el.age.value),
                gender: el.gender.value,
                activity: el.activity.value,
                height: Number(el.height.value),
                targetWeight: Number(el.targetWeight.value),
            },
            { mode: mode, months: Number(el.months.value) },
            cur ? cur.weight : start,
        );
        var text;
        if (s.ok) {
            text =
                "Önerilen günlük kalori: " +
                U.formatNumber(s.value, 0) +
                " kcal (günlük harcama ≈ " +
                U.formatNumber(s.tdee, 0) +
                " kcal).";
            if (s.capped) {
                text +=
                    " Hedef sürede ulaşmak güvenli sınırı aşardı; öneri sınırda tutuldu, hedefe yaklaşık " +
                    U.formatNumber(s.monthsNeeded, 1) +
                    " ayda ulaşılır.";
            }
        } else if (s.status === "minor") {
            text = "18 yaş altında kalori hedefi otomatik hesaplanmaz; Manuel'i seçip kendi hedefini gir.";
        } else {
            text = "Önerilen kaloriyi görmek için kişisel bilgilerini, hedef türünü ve hedef süreyi gir.";
        }
        // Kilo vermede hedef kilo BKİ 18,5 sınırının altındaysa, kaydetmeden önce uyar (saveSettings aynı kuralla reddeder).
        var minTarget = C.minTargetWeight(Number(el.height.value));
        if (mode === "lose" && minTarget !== null && Number(el.targetWeight.value) > 0 && Number(el.targetWeight.value) < minTarget) {
            text += " Hedef kilon BKİ 18,5 sınırının altında; boyuna göre en az " + U.formatNumber(minTarget, 1) + " kg olmalı.";
        }
        setText("calorieSuggestion", text);
        updateGoalDurationUi(el);
        return s;
    }

    // Ayarlar > Kişisel Hedefler: hedef süre satırı, canlı not, yeniden başlat düğmesi ve "süre doldu" uyarısı.
    // Tüm süre mantığı Calc.goalDuration'dan gelir; burada ayrıca hesap yapılmaz. Gösterilen kalan gün HAM sayıdır
    // (formüldeki 28 gün tabanı burada yoktur).
    function dmy(s) {
        return String(s).split("-").reverse().join(".");
    }
    function setNote(key, text) {
        setText(key, text);
        $$('[data-bind="' + key + '"]').forEach(function (n) {
            n.hidden = !text;
        });
    }
    function daysLabel(days) {
        var p = C.splitDays(days);
        var out = [];
        if (p.months) {
            out.push(p.months + " ay");
        }
        if (p.days || !p.months) {
            out.push(p.days + " gün");
        }
        return out.join(" ");
    }
    function updateGoalDurationUi(el) {
        var data = S.get();
        var saved = data.goals;
        var today = U.today();
        var formMode = el.goalMode.value;
        var formMonths = Number(el.months.value);
        var hasSaved =
            (saved.mode === "lose" || saved.mode === "gain") &&
            typeof saved.months === "number" &&
            saved.months > 0 &&
            U.isDateString(saved.startDate);
        var changed = !hasSaved || saved.mode !== formMode || saved.months !== formMonths;
        var info = "";
        var live = "";
        var expired = "";
        if (hasSaved && !changed) {
            var d = C.goalDuration(saved, today);
            info =
                "Başlangıç: " + dmy(d.startDate) + " · Bitiş: " + dmy(d.endDate) + " · " +
                (d.expired ? "Süre doldu" : "Kalan: " + daysLabel(d.daysRemaining));
            var g = C.dailyCalorieGoal(data);
            if (g.detail && g.detail.expired) {
                expired = "Hedef süren doldu, yeni süre seç.";
            }
        } else if ((formMode === "lose" || formMode === "gain") && formMonths >= 1 && formMonths <= SPEC.goals.months[1]) {
            var f = C.goalDuration({ months: formMonths, startDate: today }, today);
            live = "Bugünden itibaren " + formMonths + " ay → bitiş " + dmy(f.endDate);
        }
        setNote("goalDurationInfo", info);
        setNote("goalDurationLive", live);
        setNote("goalExpired", expired);
        $$("[data-goal-restart-wrap]").forEach(function (n) {
            n.hidden = !(hasSaved && !changed);
        });
    }

    function restartGoal() {
        confirmAction({
            title: "Süre bugünden yeniden başlasın mı?",
            message: "Hedef süren bugünden itibaren baştan sayılır; bitiş tarihin ve günlük kalori önerin buna göre güncellenir.",
            confirmLabel: "Yeniden başlat",
            danger: false,
        }).then(function (yes) {
            if (yes && report(S.restartGoalDuration(), "Süre bugünden yeniden başlatıldı.")) {
                updateGoalUi();
            }
        });
    }

    function download(name, mime, text) {
        var blob = new Blob([text], { type: mime });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () {
            URL.revokeObjectURL(url);
        }, 1000);
    }

    function exportFile(kind) {
        try {
            if (kind === "json") {
                download("diyetistan-yedek-" + U.today() + ".json", "application/json", S.exportJSON());
                toast("JSON yedeği hazırlandı.", "success");
            } else {
                download("diyetistan-" + U.today() + ".csv", "text/csv;charset=utf-8", S.exportCSV());
                toast("CSV dosyası hazırlandı.", "success");
            }
        } catch (e) {
            toast("Dosya oluşturulamadı: " + e.message, "error");
        }
    }

    /* PDF raporu: Raporlar sayfasında seçili tarih aralığını kullanır. Kütüphane ve yazı tipi yalnızca tıklanınca yüklenir;
       PDF tarayıcıda üretilir, sunucuya bir şey gönderilmez. Çizim assets/js/pdf.js içindedir. */
    var pdfBusy = false;
    function loadScriptOnce(src, check) {
        return new Promise(function (resolve, reject) {
            if (check()) {
                resolve();
                return;
            }
            var el = document.createElement("script");
            el.src = src;
            el.onload = resolve;
            el.onerror = function () {
                reject(new Error("dosya yüklenemedi"));
            };
            document.body.appendChild(el);
        });
    }
    function pdfPayload(range) {
        var data = S.get();
        var col = C.collect(data, range.start, range.end);
        var p = data.profile;
        var calGoal = C.dailyCalorieGoal(data).value;
        var wl = C.dailyWaterGoal(data).value;
        var mode = data.goals.mode;
        var ws = col.weights;
        var cur = ws.length ? ws[ws.length - 1] : null;
        var avgW = U.average(C.values(col.water));
        var mp = U.average(C.values(col.protein));
        var rows = [];
        Object.keys(data.days)
            .filter(function (k) {
                return k >= range.start && k <= range.end && C.dayHasData(data.days[k]);
            })
            .sort()
            .forEach(function (k) {
                var d = data.days[k];
                var meals = [];
                function add(list, nameFn) {
                    list.forEach(function (m, i) {
                        if (C.mealHasData(m)) {
                            meals.push({ name: nameFn(i), text: C.mealText(m).split("\n").join(", "), cal: m.calories });
                        }
                    });
                }
                add(d.meals, C.mealName);
                add(d.snacks, C.snackName);
                rows.push({ dateLabel: U.formatDate(k, "day"), meals: meals, total: C.dayTotals(d).calories, water: d.waterMl });
            });
        return {
            name: [p.name, p.surname].filter(Boolean).join(" "),
            rangeStart: range.start,
            rangeEnd: range.end,
            rangeText: U.formatDate(range.start, "short") + " – " + U.formatDate(range.end, "short"),
            generated: U.formatDate(U.today(), "short"),
            startWeight: p.startWeight,
            targetWeight: p.targetWeight,
            curWeight: cur ? cur.weight : null,
            weightChange: cur ? Math.round((cur.weight - p.startWeight) * 10) / 10 : null,
            weightChangeLabel: "Başlangıca göre değişim",
            weights: ws.map(function (r) {
                return { date: r.date, y: r.weight };
            }),
            calories: col.calories,
            calGoal: calGoal,
            calWarn: function (v) {
                return typeof calGoal === "number" && v > calGoal && !C.calorieGoalMet(mode, v, calGoal);
            },
            avgCal: U.average(C.values(col.calories)),
            water: col.water,
            waterGoalMl: typeof wl === "number" ? wl * 1000 : null,
            avgWater: avgW,
            macros:
                mp === null
                    ? null
                    : {
                          protein: mp,
                          carbs: U.average(C.values(col.carbs)),
                          fat: U.average(C.values(col.fat)),
                          sugar: U.average(C.values(col.sugar)),
                      },
            loggedDays: col.loggedDays,
            mealCount: col.mealCount,
            snackCount: col.snackCount,
            rows: rows,
        };
    }
    // PDF penceresi: aralık Raporlar sayfasından bağımsızdır; her açılışta "Son 1 ay" ile başlar.
    var pdfUi = { range: "30d", start: "", end: "", bound: false };
    function pdfDialog() {
        return $(".pdf-dialog");
    }
    function renderPdfDialog() {
        var d = pdfDialog();
        renderSegmented("pdf", pdfUi.range);
        $("[data-pdf-custom]", d).hidden = pdfUi.range !== "custom";
        $("[data-pdf-start]", d).value = pdfUi.start;
        $("[data-pdf-end]", d).value = pdfUi.end;
        $("[data-pdf-error]", d).hidden = true;
    }
    function openPdfDialog() {
        var d = pdfDialog();
        pdfUi.range = "30d";
        pdfUi.start = U.addDays(U.today(), -29);
        pdfUi.end = U.today();
        if (!pdfUi.bound) {
            pdfUi.bound = true;
            d.addEventListener("input", function (e) {
                if (e.target.hasAttribute("data-pdf-start")) {
                    pdfUi.start = e.target.value;
                } else if (e.target.hasAttribute("data-pdf-end")) {
                    pdfUi.end = e.target.value;
                }
                $("[data-pdf-error]", d).hidden = true;
            });
        }
        renderPdfDialog();
        if (typeof d.showModal === "function") {
            d.showModal();
        }
    }
    function exportPdf() {
        if (pdfBusy) {
            return;
        }
        var d = pdfDialog();
        var range = rangeFor(pdfUi.range, pdfUi.start, pdfUi.end);
        if (!range) {
            var err = $("[data-pdf-error]", d);
            err.textContent = "Başlangıç tarihi bitiş tarihinden sonra olamaz.";
            err.hidden = false;
            return;
        }
        d.close();
        var payload;
        try {
            payload = pdfPayload(range);
        } catch (e) {
            toast(e.message, "error");
            return;
        }
        pdfBusy = true;
        toast("PDF hazırlanıyor…", "success");
        loadScriptOnce("assets/vendor/jspdf.umd.min.js", function () {
            return !!(window.jspdf && window.jspdf.jsPDF);
        })
            .then(function () {
                return loadScriptOnce("assets/vendor/pdf-fonts.js?v=1", function () {
                    return !!window.DiyetistanPdfFonts;
                });
            })
            .then(function () {
                return loadScriptOnce("assets/js/pdf.js?v=1", function () {
                    return !!window.DiyetistanPdf;
                });
            })
            .then(function () {
                return fetch("assets/icons/icon-192.png")
                    .then(function (r) {
                        return r.blob();
                    })
                    .then(function (b) {
                        return new Promise(function (res) {
                            var fr = new FileReader();
                            fr.onload = function () {
                                res(fr.result);
                            };
                            fr.onerror = function () {
                                res(null);
                            };
                            fr.readAsDataURL(b);
                        });
                    })
                    .catch(function () {
                        return null;
                    });
            })
            .then(function (logo) {
                var doc = window.DiyetistanPdf.build(payload, logo);
                doc.save("diyetistan-rapor-" + U.today() + ".pdf");
                toast("PDF raporu hazırlandı.", "success");
            })
            .catch(function (e) {
                toast("PDF oluşturulamadı: " + e.message, "error");
            })
            .then(function () {
                pdfBusy = false;
            });
    }

    function handleImport(file) {
        if (!file) {
            return;
        }
        var reader = new FileReader();
        reader.onerror = function () {
            toast("Dosya okunamadı.", "error");
        };
        reader.onload = function () {
            var res = S.parseImport(String(reader.result));
            if (!res.ok) {
                toast(res.message, "error");
                return;
            }
            var s = res.summary;
            confirmAction({
                title: "Veriler değiştirilsin mi?",
                message:
                    "Mevcut tüm veriler dosyadaki verilerle değiştirilecek (" +
                    s.weights +
                    " kilo kaydı, " +
                    s.days +
                    " günlük kayıt, " +
                    s.templates +
                    " şablon). Mevcut veriler otomatik olarak yedeklenir.",
                confirmLabel: "İçe Aktar",
                danger: false,
            }).then(function (yes) {
                if (!yes) {
                    return;
                }
                clearTimeout(ui.autosaveTimer);
                ui.dirty = false;
                if (report(S.applyImport(res.data), "Veriler içe aktarıldı.")) {
                    render();
                }
            });
        };
        reader.readAsText(file);
    }

    function resetAll() {
        confirmAction({
            title: "Tüm veriler sıfırlansın mı?",
            message: "Bütün kilo ve günlük kayıtların ile ayarların silinecek. Silmeden önce otomatik bir yedek alınır.",
            confirmLabel: "Sıfırla",
        }).then(function (yes) {
            if (!yes) {
                return;
            }
            clearTimeout(ui.autosaveTimer);
            ui.dirty = false;
            if (report(S.reset(), "Tüm veriler sıfırlandı.")) {
                render();
            }
        });
    }

    /* ----------------------------------------------------------------------
       Olaylar
    ---------------------------------------------------------------------- */
    function stepDate(delta) {
        changeDate(U.addDays(ui.date, delta));
    }

    function onClick(event) {
        if (!event.target.closest('[data-action="row-menu"]')) {
            closeRowMenu();
        }
        var menuToggle = event.target.closest('[data-action="template-menu"]');
        closeTemplateMenus(menuToggle ? menuToggle.closest(".meal-card-template") : null);
        var scoreBtn = event.target.closest(".score-picker-button");
        if (scoreBtn) {
            var picker = scoreBtn.closest(".score-picker");
            var value = Number(scoreBtn.getAttribute("data-value"));
            setScore(picker.getAttribute("data-score"), getScore(picker.getAttribute("data-score")) === value ? null : value);
            onDailyEdit();
            return;
        }
        var seg = event.target.closest(".segmented-button");
        if (seg) {
            var name = seg.closest(".segmented").getAttribute("data-segmented");
            if (name === "pdf") {
                pdfUi.range = seg.getAttribute("data-value");
                renderPdfDialog();
                return;
            }
            if (name === "overview") {
                ui.overviewRange = seg.getAttribute("data-value");
            } else {
                ui.reportRange = seg.getAttribute("data-value");
            }
            render();
            return;
        }
        var btn = event.target.closest("[data-action]");
        if (!btn) {
            return;
        }
        var action = btn.getAttribute("data-action");
        var id = btn.getAttribute("data-id");
        var m = action.match(/^(weight)-(edit|delete|cancel)$/);
        if (m) {
            if (m[2] === "edit") {
                if (isCompactLayout()) {
                    openEditSheet(m[1], id);
                } else {
                    startEdit(m[1], id);
                }
            } else if (m[2] === "delete") {
                deleteRecord(m[1], id);
            } else {
                resetEntryForm(m[1]);
            }
            return;
        }
        var actions = {
            "date-prev": function () {
                stepDate(-1);
            },
            "date-next": function () {
                stepDate(1);
            },
            "date-today": function () {
                changeDate(U.today());
            },
            "product-show": function () {
                resetProductFilter();
                renderProducts();
                $(".food-dialog").showModal();
            },
            "food-add": function () {
                if (isCompactLayout()) {
                    openFoodSheetForAdd(btn.closest(".meal-card"));
                } else {
                    addFood(btn.closest(".meal-card"));
                }
            },
            "meal-collapse-toggle": function () {
                var card = btn.closest(".meal-card");
                ui.expandedMealCards[cardKey(card)] = true;
                updateDailySummary(readDailyForm(false).day);
                var addBtn = $('[data-action="food-add"]', card);
                if (addBtn) {
                    addBtn.focus();
                }
            },
            "food-row-open": function () {
                openFoodSheetForRow(btn.closest(".meal-card-foods-item"));
            },
            "food-sheet-close": closeFoodSheet,
            "food-sheet-back": backToFoodSheetSearch,
            "food-sheet-select": function () {
                var product = findProductById(btn.getAttribute("data-product"));
                if (!product) {
                    return;
                }
                foodSheet.manual = false;
                foodSheet.product = product;
                foodSheet.amount = product.amount;
                showFoodSheetStep("amount");
                renderFoodSheetAmountStep();
            },
            "food-sheet-manual": function () {
                foodSheet.manual = true;
                foodSheet.manualName = $("[data-food-sheet-search]", ensureFoodSheet()).value.trim();
                foodSheet.manualCalories = null;
                showFoodSheetStep("amount");
                renderFoodSheetAmountStep();
            },
            "food-sheet-amount-minus": function () {
                stepFoodSheetAmount(-1);
            },
            "food-sheet-amount-plus": function () {
                stepFoodSheetAmount(1);
            },
            "food-sheet-chip": function () {
                setFoodSheetAmount(Number(btn.getAttribute("data-value")));
            },
            "food-sheet-submit": function () {
                submitFoodSheet(false);
            },
            "food-sheet-submit-again": function () {
                submitFoodSheet(true);
            },
            "food-sheet-delete": deleteFoodSheetRow,
            "food-remove": function () {
                btn.closest(".meal-card-foods-item").remove();
                onDailyEdit();
            },
            "template-menu": function () {
                toggleTemplateMenu(btn);
            },
            "template-save": function () {
                saveMealAsTemplate(btn.closest(".meal-card"));
            },
            "template-apply": function () {
                applyTemplate(btn.closest(".meal-card"), id);
            },
            "template-edit": function () {
                renameTemplate(id);
            },
            "template-delete": function () {
                deleteTemplate(id);
            },
            "row-menu": function () {
                openRowMenu(btn);
            },
            "template-dialog-cancel": function () {
                $(".template-dialog").close();
            },
            "water-minus": function () {
                changeWater(-250);
            },
            "water-plus": function () {
                changeWater(250);
            },
            "coffee-minus": function () {
                changeCoffee(-1);
            },
            "coffee-plus": function () {
                changeCoffee(1);
            },
            "milk-minus": function () {
                changeMilk(-50);
            },
            "milk-plus": function () {
                changeMilk(50);
            },
            "goal-restart": function () {
                restartGoal();
            },
            "export-json": function () {
                exportFile("json");
            },
            "export-csv": function () {
                exportFile("csv");
            },
            "export-pdf": openPdfDialog,
            "pdf-create": exportPdf,
            "import-json": function () {
                $("[data-import-input]").click();
            },
            "reset-data": resetAll,
        };
        if (actions[action]) {
            actions[action]();
        }
    }

    // Sayfa gizlenirken / kapanırken bekleyen günlük kaydı yazar ve buluta göndermeyi dener.
    // İdempotent: commitDaily başarılı olunca ui.dirty false olur, aynı anda gelen diğer olaylar bir şey yapmaz.
    // Sınırlama: formda doğrulama hatası varsa kayıt yapılmaz (hatalı veri sessizce kaydedilmez); bu durumda
    // taslak/geri yükleme mekanizması yoktur, düzeltilmemiş alanlar sayfa kapanırsa kaybolur.
    function flushPendingDaily() {
        if (!ui.dirty || !tabCanWrite()) {
            return;
        }
        // Hatalı alan varsa commitDaily'yi çağırmayız: gizli sayfada hata bildirimi göstermez ve "bir kez bildir"
        // bayrağını boşa harcamaz. Bekleyen 700 ms zamanlayıcı normal akışta hatayı işaretler.
        if (readDailyForm(false).errors.length) {
            return;
        }
        if (commitDaily(false) && window.DiyetistanSync && typeof window.DiyetistanSync.flush === "function") {
            window.DiyetistanSync.flush();
        }
    }

    // Güncelleme penceresi ("Yenile") için: bekleyen günlük formu yerele yazar.
    // Formda hatalı alan varsa kayıt yapılmaz ve errors: true döner (pencere kullanıcıyı uyarır).
    function prepareForReload() {
        if (!ui.dirty || !tabCanWrite()) {
            return { errors: false };
        }
        if (readDailyForm(false).errors.length) {
            return { errors: true };
        }
        commitDaily(false);
        return { errors: false };
    }

    function bindEvents() {
        window.DiyetistanReload = { prepare: prepareForReload };
        document.addEventListener("click", onClick);
        // "Makro detayı" popover'ı: düğmeye dokununca aç/kapat, dışarı dokununca kapat, Esc ile kapat.
        document.addEventListener("click", function (e) {
            var pop = $("[data-macro-more-popover]");
            if (!pop) {
                return;
            }
            if (e.target.closest("[data-macro-more-toggle]")) {
                setMacroMore(pop.hidden);
            } else if (!pop.hidden && !e.target.closest("[data-macro-more-popover]")) {
                setMacroMore(false);
            }
        });
        document.addEventListener("keydown", function (e) {
            var pop = $("[data-macro-more-popover]");
            if (e.key === "Escape" && pop && !pop.hidden) {
                setMacroMore(false);
                var btn = $("[data-macro-more-toggle]");
                if (btn) {
                    btn.focus();
                }
            }
        });
        window.addEventListener("hashchange", function () {
            showPage(pageFromHash());
        });
        window.addEventListener("beforeunload", function () {
            if (ui.dirty) {
                commitDaily(false);
            }
        });
        // Mobil tarayıcılarda (özellikle iOS Safari) uygulama değiştirme, ekran kilidi ya da sekmenin arka plana
        // atılması "beforeunload" tetiklemeyebilir; bekleyen otomatik kaydı (700 ms) bu olaylarda hemen yazarız.
        document.addEventListener("visibilitychange", function () {
            if (document.visibilityState === "hidden") {
                flushPendingDaily();
            }
        });
        window.addEventListener("pagehide", flushPendingDaily);

        $$("[data-date-input]").forEach(function (input) {
            input.addEventListener("change", function () {
                changeDate(input.value);
            });
        });

        var daily = dailyForm();
        daily.addEventListener("input", onDailyEdit);
        daily.addEventListener("input", function (e) {
            if (e.target.matches('[data-field="food"]')) {
                var row = e.target.closest(".meal-card-foods-item");
                var linked = findProductById(row.getAttribute("data-product"));
                if (linked && U.nameKey(e.target.value) !== U.nameKey(linked.name)) {
                    unlinkProduct(row);
                }
                // Yemek adı tamamen silinince satırın kcal değeri de silinir.
                if (e.target.value.trim() === "" && mealField(row, "foodCalories").value !== "") {
                    mealField(row, "foodCalories").value = "";
                    onDailyEdit();
                }
                showFoodSuggestions(e.target, false);
            } else if (e.target.matches('[data-field="foodAmount"]')) {
                recalcFoodCalories(e.target.closest(".meal-card-foods-item"));
                onDailyEdit();
            }
        });
        daily.addEventListener("keydown", onFoodKeydown);
        daily.addEventListener("change", onFoodChange);
        // Öneriye tıklarken yemek adı alanı odağını kaybetmesin.
        daily.addEventListener("mousedown", function (e) {
            if (e.target.closest(".meal-card-foods-item-suggestion")) {
                e.preventDefault();
            }
        });
        daily.addEventListener("click", function (e) {
            var btn = e.target.closest(".meal-card-foods-item-suggestion");
            if (btn) {
                applySuggestion($('[data-field="food"]', btn.closest(".meal-card-foods-item")), btn);
                return;
            }
            // Boş yemek adı kutusuna tıklayınca bu öğünün sık yedikleri öneri olarak açılır.
            var input = e.target.closest('[data-field="food"]');
            if (input && !input.value.trim()) {
                showFoodSuggestions(input, false);
            }
        });
        daily.addEventListener("focusin", function (e) {
            if (e.target.matches('[data-field="food"]') && !e.target.value.trim()) {
                showFoodSuggestions(e.target, false);
            }
        });
        document.addEventListener("click", function (e) {
            if (!e.target.closest(".meal-card-foods-item-name")) {
                closeFoodSuggestions();
            }
        });
        $("[data-food-search]").addEventListener("input", function (e) {
            ui.productFilter.query = e.target.value;
            renderProducts();
        });
        $("[data-food-category]").addEventListener("change", function (e) {
            ui.productFilter.category = e.target.value;
            renderProducts();
        });
        $(".food-dialog").addEventListener("click", function (e) {
            if (e.target === e.currentTarget) {
                e.currentTarget.close();
            }
        });
        var templateDialog = $(".template-dialog");
        templateDialog.addEventListener("click", function (e) {
            if (e.target === e.currentTarget) {
                e.currentTarget.close();
            }
        });
        templateDialog.addEventListener("close", function () {
            ui.templateDraft = null;
        });
        $(".template-dialog-form").addEventListener("submit", function (e) {
            e.preventDefault();
            submitTemplateDialog();
        });
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape") {
                closeTemplateMenus(null);
            }
        });
        daily.addEventListener("submit", function (e) {
            e.preventDefault();
            commitDaily(true);
        });

        ["weight"].forEach(function (kind) {
            $('[data-form="' + kind + '"]').addEventListener("submit", function (e) {
                e.preventDefault();
                submitRecord(kind);
            });
        });

        var settings = $('[data-form="settings"]');
        settings.addEventListener("submit", function (e) {
            e.preventDefault();
            submitSettings();
        });
        settings.addEventListener("input", function (e) {
            var s = updateGoalUi();
            // Manuele ilk geçişte kalori boşsa önerilen değer başlangıç olarak yazılır.
            if (e.target.name === "calorieSource" && e.target.value === "manual" && !settings.elements.calories.value && s.ok) {
                settings.elements.calories.value = String(s.value);
            }
            // Manuele ilk geçişte su boşsa önerilen değer başlangıç olarak yazılır.
            if (e.target.name === "waterSource" && e.target.value === "manual" && !settings.elements.waterLiters.value) {
                var w = C.suggestWater(Number(settings.elements.startWeight.value));
                if (w !== null) {
                    settings.elements.waterLiters.value = String(w);
                }
            }
        });

        $("[data-import-input]").addEventListener("change", function (e) {
            handleImport(e.target.files[0]);
            e.target.value = "";
        });
        $("[data-report-start]").addEventListener("change", function (e) {
            ui.customStart = e.target.value;
            renderReports();
        });
        $("[data-report-end]").addEventListener("change", function (e) {
            ui.customEnd = e.target.value;
            renderReports();
        });
    }

    /* ----------------------------------------------------------------------
       Özel form kontrolleri (açılır menü ve takvim)
       Yerel select ve input[type=date] elemanları gizlenir ama değer kaynağı olarak kalır; böylece
       mevcut okuma/yazma kodu ve change dinleyicileri aynen çalışır. Görünen arayüz bunların üstüne kurulur.
    ---------------------------------------------------------------------- */
    var controls = { open: null, all: [] };

    function closeControl() {
        var c = controls.open;
        if (!c) {
            return;
        }
        controls.open = null;
        c.popover.hidden = true;
        c.trigger.setAttribute("aria-expanded", "false");
    }
    function openControl(c) {
        closeControl();
        c.refresh();
        c.popover.hidden = false;
        c.trigger.setAttribute("aria-expanded", "true");
        // Sağ kenardan taşıyorsa açılır paneli tetikleyicinin sağına hizala.
        c.popover.classList.remove(c.alignClass);
        if (c.popover.getBoundingClientRect().right > document.documentElement.clientWidth - 16) {
            c.popover.classList.add(c.alignClass);
        }
        controls.open = c;
        c.afterOpen();
    }
    function toggleControl(c) {
        if (controls.open === c) {
            closeControl();
        } else {
            openControl(c);
        }
    }
    function fireChange(el) {
        ["input", "change"].forEach(function (type) {
            el.dispatchEvent(new Event(type, { bubbles: true }));
        });
    }
    // Kod tarafından yapılan "el.value = ..." atamalarında görünen metni de güncelle.
    function watchValue(el, proto, onChange) {
        var desc = Object.getOwnPropertyDescriptor(proto, "value");
        Object.defineProperty(el, "value", {
            configurable: true,
            get: function () {
                return desc.get.call(el);
            },
            set: function (v) {
                desc.set.call(el, v);
                onChange();
            },
        });
    }
    function buildControl(native, name, triggerHtml, popover) {
        var wrap = document.createElement("div");
        wrap.className = name;
        var trigger = document.createElement("button");
        trigger.type = "button";
        trigger.className = native.className + " " + name + "-trigger";
        trigger.setAttribute("aria-expanded", "false");
        if (native.getAttribute("aria-label")) {
            trigger.setAttribute("aria-label", native.getAttribute("aria-label"));
        }
        trigger.innerHTML = triggerHtml;
        popover.hidden = true;
        // Sıra önemli: tetikleyici ilk etiketlenebilir eleman olduğu için <label> tıklaması onu açar.
        native.parentNode.insertBefore(wrap, native);
        wrap.appendChild(trigger);
        wrap.appendChild(popover);
        wrap.appendChild(native);
        native.hidden = true;
        // Boş alana tıklamak, saran <label> üzerinden tetikleyiciyi yeniden tıklatmasın.
        popover.addEventListener("click", function (e) {
            if (!e.target.closest("button")) {
                e.preventDefault();
            }
        });
        return { wrap: wrap, trigger: trigger };
    }

    function enhanceSelect(select) {
        var menu = document.createElement("ul");
        menu.className = "custom-select-menu";
        menu.setAttribute("role", "listbox");
        menu.innerHTML = Array.prototype.filter
            .call(select.options, function (opt) {
                return opt.value !== "";
            })
            .map(function (opt) {
                return (
                    '<li><button class="custom-select-option" type="button" role="option" data-value="' +
                    esc(opt.value) +
                    '"><span class="custom-select-option-text">' +
                    esc(opt.textContent) +
                    '</span><svg class="custom-select-option-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-tick-02"></use></svg></button></li>'
                );
            })
            .join("");
        var built = buildControl(
            select,
            "custom-select",
            '<span class="custom-select-trigger-text"></span><svg class="custom-select-trigger-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-arrow-down-01"></use></svg>',
            menu,
        );
        var trigger = built.trigger;
        var text = $(".custom-select-trigger-text", trigger);
        var options = $$(".custom-select-option", menu);

        var c = {
            wrap: built.wrap,
            trigger: trigger,
            popover: menu,
            alignClass: "custom-select-menu--align-end",
            refresh: function () {
                var current = select.options[select.selectedIndex];
                text.textContent = current ? current.textContent : "";
                options.forEach(function (btn) {
                    var on = btn.getAttribute("data-value") === select.value;
                    btn.classList.toggle("custom-select-option--selected", on);
                    btn.setAttribute("aria-selected", on ? "true" : "false");
                });
            },
            afterOpen: function () {
                var selected = $(".custom-select-option--selected", menu) || options[0];
                if (selected) {
                    selected.focus();
                }
            },
        };
        watchValue(select, HTMLSelectElement.prototype, c.refresh);
        controls.all.push(c);
        c.refresh();

        trigger.addEventListener("click", function () {
            toggleControl(c);
        });
        trigger.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                openControl(c);
            }
        });
        options.forEach(function (btn) {
            btn.addEventListener("click", function () {
                select.value = btn.getAttribute("data-value");
                fireChange(select);
                closeControl();
                trigger.focus();
            });
        });
        menu.addEventListener("keydown", function (e) {
            var i = options.indexOf(document.activeElement);
            var next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: options.length - 1 }[e.key];
            if (next !== undefined) {
                e.preventDefault();
                options[clamp(next, 0, options.length - 1)].focus();
            }
        });
    }

    function enhanceDate(input) {
        var popover = document.createElement("div");
        popover.className = "custom-date-popover";
        popover.setAttribute("role", "dialog");
        popover.setAttribute("aria-label", "Tarih seç");
        var navButton = function (step, icon, label) {
            return (
                '<button class="button button--secondary button--icon button--small" type="button" data-step="' +
                step +
                '" aria-label="' +
                label +
                '">' +
                iconHtml("button-icon", icon) +
                "</button>"
            );
        };
        popover.innerHTML =
            '<div class="custom-date-header">' +
            navButton(-12, "hi-arrow-left-double", "Önceki yıl") +
            navButton(-1, "hi-arrow-left-01", "Önceki ay") +
            '<span class="custom-date-title" aria-live="polite"></span>' +
            navButton(1, "hi-arrow-right-01", "Sonraki ay") +
            navButton(12, "hi-arrow-right-double", "Sonraki yıl") +
            "</div>" +
            '<div class="custom-date-weekdays">' +
            ["Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"]
                .map(function (d) {
                    return '<span class="custom-date-weekday">' + d + "</span>";
                })
                .join("") +
            "</div>" +
            '<div class="custom-date-grid"></div>' +
            '<div class="custom-date-footer"><button class="button button--secondary button--small" type="button" data-today><span class="button-label">Bugün</span></button></div>';
        var built = buildControl(
            input,
            "custom-date",
            '<svg class="custom-date-trigger-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#' +
                // data-date-icon: tarih alanı kendi simgesini seçebilir (ör. Yönetim > Kayıtları gör); yoksa eski kural geçerli.
                (input.getAttribute("data-date-icon") || (input.hasAttribute("data-date-input") ? "hi-calendar-02" : "hi-calendar-01")) +
                '"></use></svg><span class="custom-date-trigger-text"></span>',
            popover,
        );
        var trigger = built.trigger;
        var text = $(".custom-date-trigger-text", trigger);
        var title = $(".custom-date-title", popover);
        var grid = $(".custom-date-grid", popover);
        var todayBtn = $("[data-today]", popover);
        var view = "";
        var focusDate = "";

        function inRange(d) {
            return !((input.min && d < input.min) || (input.max && d > input.max));
        }
        function syncText() {
            var ok = U.isDateString(input.value);
            text.textContent = ok ? U.formatDate(input.value) : "Tarih seçin";
            text.classList.toggle("custom-date-trigger-text--empty", !ok);
        }
        function render() {
            var selected = input.value;
            var today = U.today();
            title.textContent = U.parseDate(view).toLocaleDateString("tr-TR", { month: "long", year: "numeric" });
            var offset = (U.parseDate(view).getDay() + 6) % 7;
            var start = U.addDays(view, -offset);
            var html = "";
            for (var i = 0; i < 42; i++) {
                var d = U.addDays(start, i);
                var cls = "custom-date-day";
                if (d.slice(0, 7) !== view.slice(0, 7)) {
                    cls += " custom-date-day--outside";
                }
                if (d === today) {
                    cls += " custom-date-day--today";
                }
                if (d === selected) {
                    cls += " custom-date-day--selected";
                }
                html +=
                    '<button class="' +
                    cls +
                    '" type="button" data-date="' +
                    d +
                    '" tabindex="' +
                    (d === focusDate ? "0" : "-1") +
                    '"' +
                    (inRange(d) ? "" : " disabled") +
                    (d === selected ? ' aria-pressed="true"' : "") +
                    ">" +
                    Number(d.slice(8)) +
                    "</button>";
            }
            grid.innerHTML = html;
            todayBtn.disabled = !inRange(today);
        }
        function focusDay(d) {
            focusDate = d;
            if (d.slice(0, 7) !== view.slice(0, 7)) {
                view = d.slice(0, 7) + "-01";
            }
            render();
            var btn = $('[data-date="' + d + '"]', grid);
            if (btn) {
                btn.focus();
            }
        }
        function pick(d) {
            if (!inRange(d)) {
                return;
            }
            input.value = d;
            fireChange(input);
            closeControl();
            trigger.focus();
        }

        var c = {
            wrap: built.wrap,
            trigger: trigger,
            popover: popover,
            alignClass: "custom-date-popover--align-end",
            refresh: function () {
                syncText();
                var base = U.isDateString(input.value) ? input.value : U.today();
                focusDate = base;
                view = base.slice(0, 7) + "-01";
                render();
            },
            afterOpen: function () {
                var btn = $('[data-date="' + focusDate + '"]', grid);
                if (btn) {
                    btn.focus();
                }
            },
        };
        watchValue(input, HTMLInputElement.prototype, syncText);
        controls.all.push(c);
        syncText();

        trigger.addEventListener("click", function () {
            toggleControl(c);
        });
        trigger.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown") {
                e.preventDefault();
                openControl(c);
            }
        });
        popover.addEventListener("click", function (e) {
            var step = e.target.closest("[data-step]");
            var day = e.target.closest("[data-date]");
            if (step) {
                view = U.addMonths(view, Number(step.getAttribute("data-step")));
                focusDate = view;
                render();
            } else if (day) {
                pick(day.getAttribute("data-date"));
            } else if (e.target.closest("[data-today]")) {
                pick(U.today());
            }
        });
        grid.addEventListener("keydown", function (e) {
            var move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
            if (move !== undefined) {
                e.preventDefault();
                focusDay(U.addDays(focusDate, move));
            } else if (e.key === "PageUp" || e.key === "PageDown") {
                e.preventDefault();
                focusDay(U.addMonths(focusDate, e.key === "PageUp" ? -1 : 1));
            }
        });
    }

    function enhanceControls() {
        $$("select").forEach(enhanceSelect);
        $$('input[type="date"]').forEach(enhanceDate);
        document.addEventListener("click", function (e) {
            if (controls.open && !controls.open.wrap.contains(e.target)) {
                closeControl();
            }
        });
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && controls.open) {
                var trigger = controls.open.trigger;
                closeControl();
                trigger.focus();
            }
        });
        // form.reset() yerel değerleri değiştirir ama value atamasından geçmez; görünümü yeniden eşitle.
        document.addEventListener("reset", function () {
            setTimeout(function () {
                controls.all.forEach(function (c) {
                    c.refresh();
                });
            }, 0);
        });
    }

    /* ---- Tanıtım turu: kurulum bitmeden tüm sayfaları sırayla gezdirir, sonunda Ayarlar'a döndürür ---- */
    // Tur kaydı hesap bazlıdır: aynı cihazda açılan yeni hesap da turu görür.
    var TOUR_KEY = "diyetistan.tour" + (window.__DIYETISTAN_USER ? "." + window.__DIYETISTAN_USER : "");

    var TOUR_GROUPS = [
        {
            name: "Menü",
            page: "settings",
            steps: [
                {
                    icon: "hi-dashboard-square-02",
                    target: '[data-nav="overview"]',
                    title: "Genel Bakış",
                    text: "Kalori durumun, hedefe ilerleyişin ve kilo tahminin tek bakışta burada.",
                },
                {
                    icon: "hi-calendar-03",
                    target: '[data-nav="daily"]',
                    title: "Günlük Kayıtlar",
                    text: "Her gün yediklerini, içtiğin suyu ve kahveni burada kaydedersin.",
                },
                {
                    icon: "hi-weight-scale",
                    target: '[data-nav="weight"]',
                    title: "Kilo Takibi",
                    text: "Tarttığında kilonu burada tarihiyle birlikte kaydedersin.",
                },
                {
                    icon: "hi-chart",
                    target: '[data-nav="reports"]',
                    title: "Raporlar",
                    text: "Seçtiğin tarih aralığı için kilo, beslenme, su ve kahve grafikleri burada.",
                },
                {
                    icon: "hi-user-multiple-02",
                    target: '[data-nav="friends"]',
                    title: "Arkadaşlar",
                    text: "Kullanıcı adıyla arkadaş ekleyebilir, isteklerini yönetebilirsin. Yeni istek geldiğinde burada bir rozet görünür.",
                },
                {
                    icon: "hi-settings-01",
                    target: '[data-nav="settings"]',
                    title: "Ayarlar",
                    text: "Her şey buradaki bilgilerinle başlar. Bu bölüm doldurulmadan diğer sayfalar açılmaz; şimdi hepsini sırayla gezeceğiz.",
                },
            ],
        },
        {
            name: "Genel Bakış",
            page: "overview",
            steps: [
                {
                    icon: "hi-calendar-02",
                    target: '[data-page-section="overview"] .page-header-tools',
                    title: "Gün seçimi",
                    text: "Ok düğmeleriyle günü değiştir, 'Bugün' düğmesiyle bugüne dön. Sayfadaki günlük bilgiler seçtiğin güne göre gösterilir. Yanındaki etiket son kilo kaydının tarihini söyler.",
                },
                {
                    icon: "hi-layers-01",
                    target: ".overview-page-summary",
                    title: "Özet kartları",
                    text: "Mevcut kilon, hedef kilon, hedefe ulaşma oranın ve günlük kalorin dört kartta toplanır.",
                },
                {
                    icon: "hi-pie-chart",
                    target: "[data-macro-more-toggle]",
                    closest: ".summary-card",
                    title: "Makro detayı",
                    text: "Günlük Kalori kartındaki P · K · Y · Ş kısaltması protein, karbonhidrat, yağ ve şeker toplamlarını gösterir. 'Makro detayı' düğmesine basınca gram cinsinden ayrıntıyı görürsün. Veritabanında olmayıp kaloriyi kendi yazdığın yemekler bu hesaba katılmaz.",
                },
                {
                    icon: "hi-chart-line-data-01",
                    target: '[data-segmented="overview"]',
                    closest: ".card",
                    title: "Kilo değişimi",
                    text: "Kilo grafiğini 1 hafta, 1 ay, 3 ay veya 6 ay aralığıyla görebilirsin. Üstte güncel, başlangıç ve hedef kilon yazar.",
                },
                {
                    icon: "hi-list-view",
                    target: '[data-html="overviewDaily"]',
                    closest: ".card",
                    title: "Günlük detaylar",
                    text: "Seçili günün öğünleri, kalorileri ve su tüketimin burada özetlenir. Kayıt yoksa Günlük Kayıtlar'a yönlendirir.",
                },
                {
                    icon: "hi-flag-01",
                    target: ".overview-motivation-message",
                    closest: ".card",
                    title: "Hedefe doğru",
                    text: "Hedef kilona ne kadar kaldığını ve hangi aşamada olduğunu gösterir.",
                },
                {
                    icon: "hi-calendar-clock",
                    target: '[data-bind="forecastValue"]',
                    closest: ".card",
                    title: "Kilo tahmini",
                    text: "Son kayıtlarına göre kilonun nasıl değişeceğini gösterir. Kilo verme ve almada ilerideki kilonu, kilo korumada ise korumak için günlük kalorini ve aylık değişimi yazar. Günlük harcadığın kalori, aldığın kalori ve aradaki fark da burada yer alır. Tahminler güvenli sınırlarda tutulur; ortalama alımın çok düşükse tahmin gösterilmez. Kartın sonunda tahminin ne kadar güvenilir olduğu da yazar.",
                },
                {
                    icon: "hi-heart-pulse",
                    target: '[data-bind="bmiValue"]',
                    closest: ".card",
                    title: "Vücut kitle endeksi",
                    text: "Boy ve kilona göre vücut kitle endeksini ve hangi aralıkta olduğunu gösterir.",
                },
            ],
        },
        {
            name: "Günlük Kayıtlar",
            page: "daily",
            steps: [
                {
                    icon: "hi-calendar-02",
                    target: '[data-page-section="daily"] .page-header-tools',
                    title: "Gün seçimi",
                    text: "Hangi gün için kayıt girdiğini buradan seç. Ok düğmeleri günü değiştirir, 'Bugün' düğmesi bugüne döner.",
                },
                {
                    icon: "hi-floppy-disk",
                    target: '[data-bind="saveStatus"]',
                    title: "Otomatik kayıt",
                    text: "Yazmayı bıraktıktan kısa süre sonra kaydın otomatik kaydedilir. Bu etiket kaydın durumunu gösterir, ayrıca kaydet düğmesine basman gerekmez.",
                },
                {
                    icon: "hi-restaurant-01",
                    target: '[data-page-section="daily"] .meal-card',
                    title: "Öğün kartları",
                    text: "Kahvaltı, Öğle Yemeği, Akşam Yemeği ve Ara Öğün için ayrı birer kart var. Yemediğin öğünü boş bırakabilirsin.",
                },
                {
                    icon: "hi-add-01",
                    target: '[data-page-section="daily"] .meal-card-foods',
                    title: "Yemek ekleme",
                    text: "'Yemek ekle'ye bas ve yemek adını yazmaya başla; veritabanından öneriler çıkar. Önerilen yemeği seçip miktarı girince kalori, hem de veritabanında varsa protein, karbonhidrat, yağ ve şeker değerleri otomatik hesaplanır. Veritabanında olmayan bir şey yediysen kaloriyi kendin de yazabilirsin.",
                },
                {
                    icon: "hi-pie-chart",
                    target: '[data-page-section="daily"] .meal-card-macros',
                    closest: ".meal-card",
                    title: "Makro özeti",
                    text: "Yemeklerini ekledikçe öğünün altında o öğünün protein, karbonhidrat, yağ ve şeker toplamları görünür. Veritabanı dışı, kalorisini kendi yazdığın yemekler bu toplama katılmaz; kaç yemeğin hesaba katılmadığı altta not olarak yazılır.",
                },
                {
                    icon: "hi-layout-template",
                    target: '[data-page-section="daily"] .meal-card-template',
                    title: "Şablon",
                    text: "Sık yediğin bir öğünü şablon olarak kaydet, sonra aynı menüyü başka günlerde tek tıkla uygula. Kayıtlı şablonları Ayarlar'dan yönetebilirsin.",
                },
                {
                    icon: "hi-droplet",
                    target: '[data-page-section="daily"] .water',
                    closest: ".card",
                    title: "Su tüketimi",
                    text: "Artı ve eksi düğmeleri 250 ml değiştirir. Günlük su hedefin altında yazar.",
                },
                {
                    icon: "hi-coffee-02",
                    target: '[data-page-section="daily"] .coffee',
                    closest: ".card",
                    title: "Kahve tüketimi",
                    text: "Kahve düğmeleri 1 tatlı kaşığı, süt düğmeleri 50 ml değiştirir. Kahve ve sütün kalorisi otomatik hesaplanır.",
                },
                {
                    icon: "hi-smile",
                    target: '[data-page-section="daily"] .daily-other',
                    closest: ".card",
                    title: "Diğer bilgiler",
                    text: "O gün tatlı isteğini ve açlık hissini 1 ile 10 arasında puanla. Bu puanlar Raporlar sayfasında grafiğe dönüşür.",
                },
            ],
        },
        {
            name: "Kilo Takibi",
            page: "weight",
            steps: [
                {
                    icon: "hi-layers-01",
                    target: ".weight-page-summary",
                    title: "Kilo özeti",
                    text: "Mevcut kilon, başlangıç ve hedef kilon, toplam verdiğin ve kalan kilo burada özetlenir.",
                },
                {
                    icon: "hi-edit-02",
                    target: '[data-form="weight"]',
                    title: "Kilo kaydı ekleme",
                    text: "Tarihi ve kilonu gir, istersen bir not ekle ve kaydet.",
                },
                {
                    icon: "hi-list",
                    target: '[data-html="weightRows"]',
                    title: "Kayıtların",
                    text: "Girdiğin tüm kilo kayıtları burada listelenir. Düzenle veya sil düğmeleriyle hatalı bir kaydı düzeltebilirsin.",
                },
            ],
        },
        {
            name: "Raporlar",
            page: "reports",
            steps: [
                {
                    icon: "hi-calendar-cog",
                    target: '[data-segmented="reports"]',
                    title: "Tarih aralığı",
                    text: "Son 7 gün, 30 gün, 3 ay veya 6 ay arasından seç. 'Özel' seçersen kendi başlangıç ve bitiş tarihini yazarsın. Tüm grafikler bu aralığa göre değişir.",
                },
                {
                    icon: "hi-weight-scale",
                    target: '[data-chart="rWeight"]',
                    closest: ".card",
                    title: "Kilo raporu",
                    text: "Seçtiğin aralıktaki kilo değişimini gösterir.",
                },
                {
                    icon: "hi-pie-chart",
                    target: '[data-chart="rMacros"]',
                    closest: ".card",
                    title: "Makro Raporu",
                    text: "Seçtiğin aralıktaki protein, karbonhidrat, yağ ve şeker tüketimini gösterir. Makrosu hesaba katılamayan (veritabanı dışı) yemek sayısı da ayrıca yazılır.",
                },
                {
                    icon: "hi-fire-02",
                    target: '[data-chart="rCalories"]',
                    closest: ".card",
                    title: "Beslenme raporu",
                    text: "Günlük kalorilerini ve kalori hedefini tutturduğun günleri gösterir.",
                },
                {
                    icon: "hi-calendar-analysis",
                    target: '[data-html="calorieBalanceRows"]',
                    closest: ".card",
                    title: "Haftalık Kalori Dengesi",
                    text: "Pazartesi-Pazar haftalarına göre son 2 haftanın kalori dengesini gösterir; üstteki tarih aralığı seçiminden etkilenmez. Hiç kalori girilmemiş günler 0 kcal sayılır ve tabloda 'kayıtsız gün' olarak ayrıca işaretlenir. Hedef kalori, Ayarlar'daki güncel günlük hedefindir.",
                },
                {
                    icon: "hi-droplet",
                    target: '[data-chart="rWater"]',
                    closest: ".card",
                    title: "Su tüketimi",
                    text: "Günlük su tüketimini hedefinle karşılaştırır.",
                },
                {
                    icon: "hi-smile",
                    target: '[data-chart="rScores"]',
                    closest: ".card",
                    title: "Tatlı isteği ve açlık",
                    text: "Günlük kayıtlarda verdiğin tatlı isteği ve açlık puanlarının zaman içindeki seyrini gösterir.",
                },
                {
                    icon: "hi-coffee-02",
                    target: '[data-chart="rCoffee"]',
                    closest: ".card",
                    title: "Kahve tüketimi",
                    text: "Kahve ve süt tüketimini gösterir.",
                },
            ],
        },
        {
            name: "Arkadaşlar",
            page: "friends",
            steps: [
                {
                    icon: "hi-user-multiple-02",
                    target: '[data-page-section="friends"] .page-header',
                    title: "Arkadaşlar",
                    text: "Kullanıcı adıyla arkadaş ekleyebilir, gelen ve giden isteklerini buradan yönetebilirsin.",
                },
                {
                    icon: "hi-user-add-01",
                    target: "[data-friend-add]",
                    title: "Arkadaş ekle",
                    text: "Eklemek istediğin kişinin kullanıcı adını tam olarak yaz; büyük/küçük harf fark etmez. İstek gönderince karşı taraf kabul veya reddedebilir.",
                },
                {
                    icon: "hi-user-multiple-02",
                    target: ".friends-slot:last-of-type",
                    title: "Arkadaşlarım",
                    text: "Kabul edilen arkadaşların burada listelenir. Bir arkadaşının satırına basınca ad soyadı, arkadaşlık tarihin ve (ikiniz de paylaşıyorsanız) bugünkü yemekleri açılır. Gelen istek varsa üstte, giden istek varsa arkadaş listenin üzerinde ayrı kartlarda görünür.",
                },
            ],
        },
        {
            name: "Ayarlar",
            page: "settings",
            steps: [
                {
                    icon: "hi-user",
                    target: '[name="age"]',
                    closest: ".card",
                    title: "Kişisel Bilgiler",
                    text: "Ad, soyad, yaş, cinsiyet, aktivite seviyesi, boy, başlangıç kilosu ve hedef kilonu gir. Kalori ve su önerisi bu bilgilerden hesaplanır.",
                },
                {
                    icon: "hi-target-01",
                    target: '[name="goalMode"]',
                    closest: ".card",
                    title: "Kişisel Hedefler",
                    text: "Hedef türünü (kilo koruma, zayıflama, kilo alma) ve hedef süreni seç. Kalori ve su hedefini 'Otomatik' bırakırsan sistem önerir, 'Manuel' seçersen kendi değerini yazarsın. Hedef süre, Genel Bakış'taki kilo tahmininin kaç ay ileriye bakacağını da belirler.",
                },
                {
                    icon: "hi-calendar-clock",
                    target: '[name="months"]',
                    closest: ".field",
                    title: "Hedef süre nasıl işler?",
                    text: "Süre, kaydettiğin gün başlar ve her gün azalır. Kaydettikten sonra burada Başlangıç, Bitiş ve Kalan süre yazar. Hedef süreyi ya da hedef türünü değiştirip kaydedersen Başlangıç o güne gelir; yeni süre o günden sayılır.",
                },
                {
                    icon: "hi-calendar-02",
                    target: '[name="months"]',
                    closest: ".field",
                    title: "Süreyi yeniden başlatmak",
                    text: "Ara verdiysen ya da süren dolduysa, kayıttan sonra görünen 'Süreyi bugünden yeniden başlat' düğmesini kullan. Aynı hedef süre bugünden itibaren tekrar sayılır, kayıtların silinmez. Basmadan önce güncel kilonu gir.",
                },
                {
                    icon: "hi-fire-02",
                    target: '[name="calorieSource"]',
                    closest: ".field",
                    title: "Kalori hedefi neden değişir?",
                    text: "Otomatik hedef, son kilona ve kalan süreye göre yeniden hesaplanır. Zayıflamada planın önündeysen hedefin biraz artabilir, gerisindeysen azalabilir; bu normaldir. 'Manuel' seçersen yazdığın değer sabit kalır.",
                },
                {
                    icon: "hi-palette",
                    target: '[name="theme"]',
                    closest: ".card",
                    title: "Görünüm",
                    text: "Açık, koyu, pembe, mor veya mavi tema seç. Seçim, 'Ayarları Kaydet' düğmesine basınca uygulanır.",
                },
                {
                    icon: "hi-home-03",
                    target: '[name="startPage"]',
                    closest: ".card",
                    title: "Tercihler",
                    text: "Uygulamayı açtığında hangi sayfanın geleceğini seç.",
                },
                {
                    icon: "hi-floppy-disk",
                    target: ".settings-page-actions",
                    title: "Ayarları Kaydet",
                    text: "Bilgilerini girdikten sonra bu düğmeye bas. Kaydedince diğer sayfalar açılır. Tema seçimin de bu düğmeye basınca uygulanır.",
                },
                {
                    icon: "hi-database",
                    target: '[data-action="product-show"]',
                    closest: ".card",
                    title: "Yemek veritabanı",
                    text: "Günlük kayıtlarda öneri olarak çıkan yemeklerin listesi. Buradan listeyi inceleyebilirsin, ancak uygulamadan ekleme, değiştirme veya silme yapılamaz.",
                },
                {
                    icon: "hi-layout-template",
                    target: '[data-html="templateRows"]',
                    closest: ".card",
                    title: "Öğün şablonları",
                    text: "Günlük Kayıtlar'daki öğün kartlarından kaydettiğin şablonlar burada listelenir. En fazla 20 şablon saklanabilir.",
                },
                {
                    icon: "hi-edit-02",
                    target: '[data-feedback]',
                    title: "Öneri gönder",
                    text: "Aklına gelen bir öneriyi, gördüğün bir hatayı ya da eklenmesini istediğin bir ürünü buradan yöneticiye yazabilirsin.",
                },
                {
                    icon: "hi-file-export",
                    target: '[data-action="export-json"]',
                    closest: ".card",
                    title: "Veri yönetimi",
                    text: "JSON dosyası tam bir yedektir; verilerini başka bir bilgisayara taşımak veya geri yüklemek için kullanılır. Verilerini CSV olarak da indirebilirsin. İçe aktarma ve sıfırlama öncesinde mevcut verilerin otomatik yedeklenir.",
                },
            ],
        },
    ];

    var TOUR_STEPS = [
        {
            icon: "hi-leaf-01",
            page: "settings",
            group: "",
            title: "Diyetistan'a hoş geldin",
            text: "Kilonu, öğünlerini, suyunu ve kahveni tek yerden takip edebilirsin. Bu turda tüm sayfaları sırayla gezip ne işe yaradıklarını göstereceğiz. Tur bitince ya da atlayınca Ayarlar sayfasına döneceksin; bilgilerini kaydetmeden diğer sayfalar açılmaz.",
            next: "Turu başlat",
        },
    ];
    TOUR_GROUPS.forEach(function (group) {
        group.steps.forEach(function (step) {
            step.group = group.name;
            step.page = group.page;
            TOUR_STEPS.push(step);
        });
    });
    TOUR_STEPS.push({
        icon: "hi-checkmark-circle-02",
        page: "settings",
        group: "",
        title: "Hazırsın",
        text: "Şimdi Ayarlar'da bilgilerini tamamlayıp 'Ayarları Kaydet' düğmesine bas. Kaydettikten sonra tüm sayfalar açılır.",
        next: "Bitir",
    });

    var tourIndex = 0;

    // null: tarayıcı depolaması kullanılamıyor, tur gösterilmez.
    function tourRead() {
        try {
            var raw = window.localStorage.getItem(TOUR_KEY);
            if (raw === "1") {
                return { main: "skipped" };
            }
            var data = JSON.parse(raw);
            return data && typeof data === "object" ? data : {};
        } catch (e) {
            return null;
        }
    }

    function tourTarget(step) {
        if (!step.target) {
            return null;
        }
        var el = $(step.target);
        if (el && step.closest) {
            el = el.closest(step.closest);
        }
        if (!el) {
            return null;
        }
        var r = el.getBoundingClientRect();
        return r.width && r.height ? el : null;
    }

    // Tur bitince ya da atlanınca her zaman Ayarlar'a dönülür; kurulum tamamlanana kadar diğer sayfalar zaten açılmaz.
    function tourEnd(skipped) {
        try {
            window.localStorage.setItem(TOUR_KEY, JSON.stringify({ main: skipped ? "skipped" : "done" }));
        } catch (e) {}
        ui.tour = false;
        $(".tour").hidden = true;
        document.removeEventListener("keydown", onTourKey);
        window.removeEventListener("resize", placeTour);
        window.removeEventListener("scroll", placeTour, true);
        showPage("settings");
        maybeShowInstallHint();
    }

    function tourClamp(v, min, max) {
        return Math.min(Math.max(v, min), Math.max(min, max));
    }

    // scrollTo === true: hedefi görünür alana kaydırır; scroll ve resize olaylarında yalnızca yeniden konumlar.
    function placeTour(scrollTo) {
        var step = TOUR_STEPS[tourIndex];
        var root = $(".tour");
        var card = $(".tour-card", root);
        var spot = $(".tour-spotlight", root);
        var target = tourTarget(step);
        if (target && scrollTo === true) {
            target.scrollIntoView({ block: "center", inline: "nearest" });
        }
        var w = card.offsetWidth;
        var h = card.offsetHeight;
        var vw = window.innerWidth;
        var vh = window.innerHeight;
        var gap = 20;
        var edge = 16;
        var left;
        var top;
        spot.classList.toggle("tour-spotlight--center", !target);
        if (!target) {
            spot.style.left = vw / 2 + "px";
            spot.style.top = vh / 2 + "px";
            spot.style.width = "0px";
            spot.style.height = "0px";
            left = (vw - w) / 2;
            top = (vh - h) / 2;
        } else {
            var r = target.getBoundingClientRect();
            spot.style.left = r.left - 4 + "px";
            spot.style.top = r.top - 4 + "px";
            spot.style.width = r.width + 8 + "px";
            spot.style.height = r.height + 8 + "px";
            if (r.right + gap + w <= vw - edge) {
                left = r.right + gap;
                top = tourClamp(r.top + r.height / 2 - h / 2, edge, vh - h - edge);
            } else if (r.left - gap - w >= edge) {
                left = r.left - gap - w;
                top = tourClamp(r.top + r.height / 2 - h / 2, edge, vh - h - edge);
            } else if (r.bottom + gap + h <= vh - edge) {
                top = r.bottom + gap;
                left = tourClamp(r.left + r.width / 2 - w / 2, edge, vw - w - edge);
            } else if (r.top - gap - h >= edge) {
                top = r.top - gap - h;
                left = tourClamp(r.left + r.width / 2 - w / 2, edge, vw - w - edge);
            } else {
                left = vw - w - edge;
                top = vh - h - edge;
            }
        }
        card.style.left = left + "px";
        card.style.top = top + "px";
    }

    function renderTour() {
        var step = TOUR_STEPS[tourIndex];
        var card = $(".tour-card");
        var last = tourIndex === TOUR_STEPS.length - 1;
        var sameGroup = TOUR_STEPS.filter(function (s) {
            return s.target && s.group === step.group;
        });
        // Tur sırasında kurulum bitmemiş olsa da ilgili sayfa gösterilir (showPage, ui.tour iken kilidi atlar).
        if (step.page && ui.page !== step.page) {
            showPage(step.page);
        }
        setIcon($(".tour-card-icon", card), "tour-card-icon", step.icon);
        $(".tour-card-title", card).textContent = step.title;
        $(".tour-card-text", card).textContent = step.text;
        $(".tour-card-progress", card).textContent = step.target
            ? step.group + " · " + (sameGroup.indexOf(step) + 1) + " / " + sameGroup.length
            : "";
        $('[data-tour="skip"]', card).hidden = last;
        $('[data-tour="prev"]', card).hidden = tourIndex === 0;
        $('[data-tour="next"] .button-label', card).textContent = step.next || "Devam";
        placeTour(true);
        $('[data-tour="next"]', card).focus();
    }

    function tourStep(delta) {
        var next = tourIndex + delta;
        if (next >= TOUR_STEPS.length) {
            tourEnd(false);
            return;
        }
        tourIndex = Math.max(0, next);
        renderTour();
    }

    function onTourClick(event) {
        var btn = event.target.closest("[data-tour]");
        if (!btn) {
            return;
        }
        var action = btn.getAttribute("data-tour");
        if (action === "skip") {
            tourEnd(true);
        } else {
            tourStep(action === "prev" ? -1 : 1);
        }
    }

    function onTourKey(event) {
        if (event.key === "Escape") {
            event.preventDefault();
            tourEnd(true);
        } else if (event.key === "ArrowRight") {
            tourStep(1);
        } else if (event.key === "ArrowLeft") {
            tourStep(-1);
        }
    }

    function startTour() {
        tourIndex = 0;
        ui.tour = true;
        $(".tour").hidden = false;
        document.addEventListener("keydown", onTourKey);
        window.addEventListener("resize", placeTour);
        window.addEventListener("scroll", placeTour, true);
        renderTour();
    }

    // Yalnızca kurulumu tamamlamamış ve turu hiç görmemiş kullanıcıya gösterilir.
    function maybeStartTour() {
        var data = tourRead();
        if (data && !data.main && !S.isSetupComplete()) {
            startTour();
        } else {
            maybeShowInstallHint();
        }
    }

    // Yalnızca yeni (kurulumu bitmemiş) kullanıcıya, telefon tarayıcısında gösterilir.
    function maybeShowInstallHint() {
        var ua = navigator.userAgent;
        var platform = /iPhone|iPod/.test(ua) ? "ios" : /Android/.test(ua) && !/; wv\)/.test(ua) ? "android" : "";
        var installed = navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
        var dlg = $(".a2hs");
        if (!platform || installed || !dlg || S.isSetupComplete() || S.get().settings.installHintSeen || $("dialog[open]")) {
            return;
        }
        dlg.classList.add("a2-" + platform);
        $("[data-a2hs-text]", dlg).textContent =
            platform === "ios"
                ? "Safari’de açıkken Paylaş menüsünden ekle. Bir kez yapman yeterli."
                : "Chrome’da açıkken menüden uygulamayı yükle. Bir kez yapman yeterli.";
        $$("[data-a2hs-close]", dlg).forEach(function (btn) {
            btn.onclick = function () {
                dlg.close();
            };
        });
        // Düğme, geri tuşu ya da Esc: her kapanışta bir daha gösterilmez.
        dlg.onclose = function () {
            S.markInstallHintSeen();
        };
        dlg.showModal();
    }

    /* ----------------------------------------------------------------------
       Tek sekme koruması
       Veriler tek bir LocalStorage kaydı olarak tutulur ve her sekme kendi bellekteki kopyasını yazar; iki sekme
       birlikte çalışırsa sonra kaydeden diğerinin değişikliğini ezer. Bu yüzden aynı anda yalnızca bir sekme
       "sahip"tir (Web Locks: sekme kapanınca ya da çökünce kilit kendiliğinden düşer, zamanlayıcı gerekmez).
       Sonradan açılan sekme modal uyarı alır, sahip sekme "başka sekme açılmak istendi" bildirimi gösterir.
       Yeni sekme isterse sahipliği devralır: önce sahip sekme bekleyen kaydını yazar, sonra kilit devredilir.
    ---------------------------------------------------------------------- */
    var TAB_LOCK = "diyetistan.tab";
    var TAB_MSG_KEY = "diyetistan.tab.msg";
    var TAB_ACK_WAIT_MS = 1500;
    var tab = { id: U.newId(), owner: false, release: null, controller: null, notice: false, guard: false };

    // Koruma etkinse (Web Locks var) yalnızca sahip sekme yazabilir; koruma yoksa her sekme yazabilir.
    function tabCanWrite() {
        return !tab.guard || tab.owner;
    }
    // presence.js yönetici ad değişikliğini yalnızca yazabilen (sahip) sekmede uygular.
    window.DiyetistanApp = { canWrite: tabCanWrite };

    function tabSend(type) {
        try {
            window.localStorage.setItem(TAB_MSG_KEY, JSON.stringify({ type: type, from: tab.id, t: Date.now() }));
        } catch (e) {
            /* ileti gönderilemedi; kilit yine de korur */
        }
    }

    function tabShowDialog(taken) {
        var dialog = $(".tab-dialog");
        $(".tab-dialog-title", dialog).textContent = taken ? "Diyetistan bu sekmede devre dışı" : "Diyetistan başka bir sekmede açık";
        $(".tab-dialog-message", dialog).textContent = taken
            ? "Başka bir sekmede devam ediliyor; bu sekmedeki kayıtlarınız korundu. Tekrar burada çalışmak isterseniz aşağıdaki düğmeyi kullanın, diğer sekme devre dışı kalır. Diğer sekme kapanırsa bu sekme kendiliğinden devreye girer."
            : "Veriler tarayıcıda tek bir kayıt olarak saklandığı için iki sekmede birlikte çalışmak, girdiğiniz bilgilerin birbirinin üzerine yazılmasına yol açabilir. Açık olan sekmeye geçebilir ya da bu sekmeyi kapatabilirsiniz. Burada devam ederseniz diğer sekme devre dışı kalır; o sekme kapanırsa bu sekme kendiliğinden devreye girer.";
        $("[data-tab-takeover]", dialog).disabled = false;
        if (!dialog.open) {
            dialog.showModal();
        }
    }

    // Sahip olunca: kilidi sekme kapanana (ya da devredilene) kadar tutar.
    function tabOwn() {
        tab.owner = true;
        var dialog = $(".tab-dialog");
        if (dialog.open) {
            dialog.close();
        }
        return new Promise(function (resolve) {
            tab.release = resolve;
        });
    }

    // Bekleme sırasında başka sekmenin yazdığı kayıtlar bu sekmenin belleğinde yoktur; kilit alınınca yeniden okunur.
    function tabRefresh() {
        S.init();
        render();
    }

    // Kilit boşalınca otomatik devralmak için sıraya girer (sahip sekme kapandığında bu sekme devreye girer).
    function tabQueue() {
        tab.controller = new AbortController();
        window.navigator.locks
            .request(TAB_LOCK, { signal: tab.controller.signal }, function () {
                tab.controller = null;
                tabRefresh();
                return tabOwn();
            })
            .catch(tabOnAbort);
    }

    // İstek, devralma (steal) yüzünden düştüyse sahiplik kaybedilmiştir; kendi iptalimizde (owner=false) bir şey yapılmaz.
    function tabOnAbort() {
        if (tab.owner) {
            tabLose();
        }
    }

    function tabLose() {
        tab.owner = false;
        tab.release = null;
        if (ui.dirty) {
            commitDaily(false);
        }
        tabShowDialog(true);
        tabQueue();
    }

    function tabTakeOver() {
        var finished = false;
        $("[data-tab-takeover]").disabled = true;
        function steal() {
            if (finished) {
                return;
            }
            finished = true;
            window.removeEventListener("storage", onAck);
            if (tab.controller) {
                tab.controller.abort();
                tab.controller = null;
            }
            window.navigator.locks
                .request(TAB_LOCK, { steal: true }, function () {
                    tabRefresh();
                    return tabOwn();
                })
                .catch(tabOnAbort);
        }
        function onAck(e) {
            if (e.key === TAB_MSG_KEY && e.newValue && JSON.parse(e.newValue).type === "ack") {
                steal();
            }
        }
        window.addEventListener("storage", onAck);
        tabSend("takeover");
        // Sahip sekme yanıt vermezse (donmuş olabilir) kısa süre sonra yine de devralınır.
        setTimeout(steal, TAB_ACK_WAIT_MS);
    }

    function tabShowNotice() {
        if (!tab.notice || document.hidden) {
            return;
        }
        tab.notice = false;
        toast("Başka bir sekmede Diyetistan açılmak istendi. Bu sekme kullanımda kalıyor, diğer sekmede uyarı gösterildi.", "warning");
    }

    function tabOnMessage(e) {
        if (e.key !== TAB_MSG_KEY || !e.newValue || !tab.owner) {
            return;
        }
        var msg;
        try {
            msg = JSON.parse(e.newValue);
        } catch (err) {
            return;
        }
        if (msg.type === "open") {
            // Kullanıcı büyük olasılıkla yeni sekmede olduğundan, bildirim bu sekme görünür olunca gösterilir.
            tab.notice = true;
            tabShowNotice();
        } else if (msg.type === "takeover") {
            if (ui.dirty) {
                commitDaily(false);
            }
            tabSend("ack");
        }
    }

    // callback(owner): kilit alındıysa true. Web Locks yoksa ya da depolama kullanılamıyorsa koruma devre dışı kalır.
    function tabInit(callback) {
        if (!window.navigator.locks || !S.status().available) {
            callback(true);
            return;
        }
        tab.guard = true;
        var dialog = $(".tab-dialog");
        // Esc ile kapanmaz; tarayıcı yine de kapatırsa (ikinci Esc) engel sürdüğü sürece yeniden açılır.
        dialog.addEventListener("cancel", function (e) {
            e.preventDefault();
        });
        dialog.addEventListener("close", function () {
            if (!tab.owner) {
                dialog.showModal();
            }
        });
        $("[data-tab-takeover]").addEventListener("click", tabTakeOver);
        window.addEventListener("storage", tabOnMessage);
        document.addEventListener("visibilitychange", tabShowNotice);
        window.navigator.locks
            .request(TAB_LOCK, { ifAvailable: true }, function (lock) {
                if (lock) {
                    callback(true);
                    return tabOwn();
                }
                tabSend("open");
                tabShowDialog(false);
                tabQueue();
                callback(false);
            })
            .catch(tabOnAbort);
    }

    // Ekranda görünen sürüm, sayfanın build sayısından (DIYETISTAN_BUILD) hesaplanır; elle sürüm yazılmaz.
    // Yüzlük devir: 84 -> 1.84, 85 -> 1.85, 100 -> 2.0, 101 -> 2.1, 200 -> 3.0 (README bölüm 14).
    function renderVersion() {
        var el = $("[data-app-version]");
        var build = Number(window.DIYETISTAN_BUILD);
        if (!el || !isFinite(build) || build < 0) {
            return;
        }
        el.textContent = "Sürüm " + (Math.floor(build / 100) + 1) + "." + (build % 100);
    }

    function init() {
        S.init();
        renderVersion();
        buildProductCategories();
        enhanceControls();
        // Yönetim sayfasındaki kayıt penceresi de aynı özel takvimi kullanır.
        window.DiyetistanControls = { enhanceDate: enhanceDate };
        buildScorePickers();
        ["weight"].forEach(resetEntryForm);
        bindEvents();
        bindStreak();
        S.subscribe(function () {
            if (!ui.suppress) {
                render();
            }
        });
        $(".tour").addEventListener("click", onTourClick);
        showPage(pageFromHash());
        tabInit(function (owner) {
            if (owner) {
                maybeStartTour();
            }
        });
    }

    init();
})();
