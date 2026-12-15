/* ==========================================================================
   admin.js
   Yönetim sayfası: tüm kullanıcıların çevrimiçi durumu. YALNIZCA admin kullanıcıda yüklenir.
   Bölümü (data-page-section="admin") kendisi kurup <main> içine ekler; index.html'de yoktur.
   Veri: yalnızca profile_status görünümünden select (asıl güvenlik RLS'tedir).
   Kullanıcı işlemleri (ad-soyad, şifre, devre dışı bırak, sil) satıra tıklayınca açılan
   pencerede (masaüstü: ortada modal, mobil: alttan kayan panel) yer alır; tabloda işlem sütunu yoktur.
   Öneriler: Bildirim Merkezi'nin altındaki "Öneriler" kartı (list_feedback / update_feedback / delete_feedback; "Yanıtla" Bildirim Merkezi'ni o kullanıcı seçili hazırlar).
   Pop-up bildirim: kullanıcı listesinin altındaki "Bildirim Merkezi" kartı (hedef: @herkes ya da bir/daha fazla @kullanıcı).
   Kullanıcıdan gelen metinler textContent ile yazılır, innerHTML kullanılmaz.
========================================================================== */
(function (global) {
    "use strict";

    var sb = global.DiyetistanSupabase;
    if (!sb || !sb.client || sb.isAdmin !== true) {
        return;
    }
    var main = document.querySelector(".app-main");
    if (!main || main.querySelector('[data-page-section="admin"]')) {
        return;
    }

    var REFRESH_MS = 30 * 1000;
    var section = null;
    var listEl = null;
    var summaryEl = null;
    var refreshBtn = null;
    var rows = null; // null: henüz yüklenmedi
    var active = false;
    var loading = false;
    var timer = null;
    var errorShown = false;
    var searchEl = null;
    var segEl = null;
    var filterText = "";
    var filterStatus = "all"; // all | online | offline
    var busy = false; // bir sunucu işlemi sürerken düğmeler devre dışı
    var dlg = null; // admin onay / bilgi penceresi (<dialog>), ilk kullanımda kurulur
    var userDlg = null; // kullanıcı ekleme penceresi (<dialog>), ilk kullanımda kurulur
    var addUserBtn = null;
    var notifySendBtn = null; // Bildirim Merkezi'ndeki "Gönder" düğmesi
    var notifyApi = null; // Bildirim Merkezi'nin dışarıya açtığı küçük giriş (Öneriler kartındaki "Yanıtla" kullanır)
    var states = null; // user_id -> devre dışı mı (true/false); null: henüz alınamadı
    var statesLoading = false;
    var reloadQueued = false;
    var deleteDlg = null; // kullanıcı silme penceresi (<dialog>), ilk kullanımda kurulur
    var sheetDlg = null; // kullanıcı işlemleri penceresi / alt paneli (<dialog>), ilk kullanımda kurulur
    var sheetRefs = null; // sheetDlg içindeki öğeler
    var sheetRow = null; // pencerede şu an gösterilen kullanıcı satırı
    var FUNCTION_NAME = "admin-users";
    var GENERIC_ERROR = "İşlem tamamlanamadı. Lütfen tekrar dene.";

    /* ---------- Yardımcılar ---------- */
    // İkonlar: assets/icons/sprite.svg içindeki <symbol id="hi-..."> kayıtları (SVG ad alanıyla üretilir).
    var SVG_NS = "http://www.w3.org/2000/svg";
    var ICON_SPRITE = "assets/icons/sprite.svg?v=3";
    function svgIcon(cls, id) {
        var svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", (cls ? cls + " " : "") + "icon");
        svg.setAttribute("aria-hidden", "true");
        var use = document.createElementNS(SVG_NS, "use");
        use.setAttribute("href", ICON_SPRITE + "#" + id);
        svg.appendChild(use);
        return svg;
    }
    function setSvgIcon(svg, cls, id) {
        svg.setAttribute("class", (cls ? cls + " " : "") + "icon");
        var use = svg.querySelector("use");
        if (use) {
            use.setAttribute("href", ICON_SPRITE + "#" + id);
        }
    }

    function el(tag, cls, text) {
        var node = document.createElement(tag);
        if (cls) {
            node.className = cls;
        }
        if (text !== undefined && text !== null) {
            node.textContent = text;
        }
        return node;
    }

    // Mevcut toast görünümüyle aynı işaretleme (app.js içindeki toast dışarıya açık değil).
    function toast(message, type) {
        var area = document.querySelector(".toast-area");
        if (!area) {
            return;
        }
        var kind = type || "success";
        var icons = { success: "hi-checkmark-circle-02", error: "hi-alert-circle", info: "hi-information-circle", warning: "hi-alert-01" };
        var node = el("div", "toast toast--" + kind);
        node.setAttribute("role", kind === "error" ? "alert" : "status");
        var icon = svgIcon("toast-icon", icons[kind]);
        icon.setAttribute("aria-hidden", "true");
        node.appendChild(icon);
        node.appendChild(el("p", "toast-message", message));
        area.appendChild(node);
        setTimeout(
            function () {
                node.remove();
            },
            kind === "error" ? 7000 : 3500
        );
    }

    function emptyState(title, text) {
        var box = el("div", "empty-state");
        box.appendChild(el("p", "empty-state-title", title));
        if (text) {
            box.appendChild(el("p", "empty-state-text", text));
        }
        return box;
    }

    function displayName(r) {
        var full = String(r.full_name || "").trim();
        return full || String(r.username || "").trim() || "—";
    }

    function formatDateTime(iso) {
        if (!iso) {
            return "Henüz yok";
        }
        var d = new Date(iso);
        if (isNaN(d.getTime())) {
            return "—";
        }
        return d.toLocaleString("tr-TR", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
        });
    }

    // Sunucunun hesapladığı saniyeyi kullanır; böylece cihaz saati yanlış olsa da doğru çıkar.
    function formatAgo(sec) {
        var s = Number(sec);
        if (!isFinite(s) || s < 60) {
            return "Az önce";
        }
        if (s < 3600) {
            return Math.floor(s / 60) + " dk önce";
        }
        if (s < 86400) {
            return Math.floor(s / 3600) + " sa önce";
        }
        return Math.floor(s / 86400) + " gün önce";
    }

    function lastSeenText(r) {
        if (!r.last_seen) {
            return "Henüz yok";
        }
        return r.is_online ? formatAgo(r.seen_ago_seconds) : formatDateTime(r.last_seen);
    }

    // Arama için: küçük harfe çevirir, Türkçe harfleri sadeleştirir (ı/İ, ş, ğ… fark etmez).
    var FOLD = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" };
    function fold(s) {
        return String(s || "")
            .toLocaleLowerCase("tr")
            .replace(/i\u0307/g, "i")
            .replace(/[çğıöşü]/g, function (c) {
                return FOLD[c] || c;
            });
    }

    function isFiltered() {
        return filterStatus !== "all" || fold(filterText).trim() !== "";
    }

    // Boşlukla ayrılan her kelime ad-soyad ya da kullanıcı adında geçmeli.
    function matches(r) {
        if (filterStatus === "online" && !r.is_online) {
            return false;
        }
        if (filterStatus === "offline" && r.is_online) {
            return false;
        }
        var tokens = fold(filterText).split(/\s+/).filter(Boolean);
        if (!tokens.length) {
            return true;
        }
        var hay = fold((r.full_name || "") + " " + (r.username || ""));
        return tokens.every(function (t) {
            return hay.indexOf(t) !== -1;
        });
    }

    function syncSegmented() {
        Array.prototype.forEach.call(segEl.querySelectorAll(".segmented-button"), function (b) {
            var on = b.getAttribute("data-value") === filterStatus;
            b.classList.toggle("segmented-button--active", on);
            b.setAttribute("aria-pressed", on ? "true" : "false");
        });
    }

    function resetFilters() {
        filterText = "";
        filterStatus = "all";
        if (searchEl) {
            searchEl.value = "";
        }
        if (segEl) {
            syncSegmented();
        }
    }

    // Çevrimiçiler üstte, sonra last_seen azalan; hiç görülmeyenler en altta.
    function sortRows(list) {
        return list.slice().sort(function (a, b) {
            var ao = a.is_online ? 1 : 0;
            var bo = b.is_online ? 1 : 0;
            if (ao !== bo) {
                return bo - ao;
            }
            var at = a.last_seen ? new Date(a.last_seen).getTime() : -Infinity;
            var bt = b.last_seen ? new Date(b.last_seen).getTime() : -Infinity;
            if (at !== bt) {
                return at < bt ? 1 : -1;
            }
            return displayName(a).localeCompare(displayName(b), "tr");
        });
    }

    /* ---------- Sunucu işlemleri (Edge Function: admin-users) ---------- */
    function setBusy(on) {
        busy = on;
        if (refreshBtn) {
            refreshBtn.disabled = on || loading;
        }
        if (addUserBtn) {
            addUserBtn.disabled = on || loading;
        }
        if (notifySendBtn) {
            notifySendBtn.disabled = on;
        }
        applySheetState();
        applyFeedbackState();
        applyAuditState();
    }

    // Edge Function'ı çağırır; her zaman { ok, data, message } ile çözülür, hata fırlatmaz.
    function callFunction(body) {
        return Promise.resolve(sb.client.functions.invoke(FUNCTION_NAME, { body: body })).then(
            function (res) {
                if (res && !res.error && res.data && res.data.ok === true) {
                    return { ok: true, data: res.data };
                }
                var err = res && res.error;
                if (err) {
                    console.error("Yönetim işlemi başarısız:", err.name || "", err.message || "");
                    if (err.context && typeof err.context.json === "function") {
                        return err.context.json().then(
                            function (j) {
                                return { ok: false, message: j && j.error ? String(j.error) : GENERIC_ERROR };
                            },
                            function () {
                                return { ok: false, message: GENERIC_ERROR };
                            }
                        );
                    }
                }
                return { ok: false, message: GENERIC_ERROR };
            },
            function (e) {
                console.error("Yönetim işlemi başarısız:", e && e.message);
                return { ok: false, message: "Sunucuya ulaşılamadı. İnternet bağlantını kontrol et." };
            }
        );
    }

    function copyText(text, fallbackInput) {
        if (global.navigator && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            return navigator.clipboard.writeText(text).then(
                function () {
                    return true;
                },
                function () {
                    return legacyCopy(fallbackInput);
                }
            );
        }
        return Promise.resolve(legacyCopy(fallbackInput));
    }

    function legacyCopy(input) {
        try {
            input.focus();
            input.select();
            return document.execCommand("copy") === true;
        } catch (e) {
            return false;
        }
    }

    /* ---------- Onay / bilgi penceresi ---------- */
    function buildDialog() {
        dlg = el("dialog", "admin-dialog");
        var form = el("form", "admin-dialog-form");
        form.method = "dialog";
        form.setAttribute("novalidate", "");
        form.appendChild(el("h2", "admin-dialog-title"));
        form.appendChild(el("p", "admin-dialog-message"));

        // "field" sınıfı gerekli: .field-input görünümü yalnızca .field içinde tanımlı.
        var secret = el("div", "admin-dialog-secret field");
        secret.hidden = true;
        var input = el("input", "field-input admin-secret-input");
        input.type = "text";
        input.setAttribute("autocomplete", "off");
        input.setAttribute("autocapitalize", "off");
        input.setAttribute("spellcheck", "false");
        input.setAttribute("aria-label", "Yeni şifre");
        var gen = el("button", "button button--secondary admin-secret-gen");
        gen.type = "button";
        var genIcon = svgIcon("button-icon", "hi-dice");
        genIcon.setAttribute("aria-hidden", "true");
        gen.appendChild(genIcon);
        gen.appendChild(el("span", "button-label", "Üret"));
        gen.addEventListener("click", function () {
            input.value = randomPassword();
            input.focus();
            input.select();
        });
        var copy = el("button", "button button--secondary admin-secret-copy");
        copy.type = "button";
        var copyIcon = svgIcon("button-icon", "hi-copy-01");
        copyIcon.setAttribute("aria-hidden", "true");
        copy.appendChild(copyIcon);
        copy.appendChild(el("span", "button-label", "Kopyala"));
        copy.addEventListener("click", function () {
            if (!input.value) {
                return;
            }
            copyText(input.value, input).then(function (ok) {
                toast(ok ? "Şifre kopyalandı." : "Kopyalanamadı. Şifreyi elle seçip kopyala.", ok ? "success" : "error");
            });
        });
        // Enter, ilk submit düğmesi olan "Vazgeç"i tetiklemesin; onay düğmesine yönlendirilir.
        input.addEventListener("keydown", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                form.querySelector(".admin-dialog-ok").click();
            }
        });
        secret.appendChild(input);
        secret.appendChild(gen);
        secret.appendChild(copy);
        form.appendChild(secret);
        form.appendChild(el("p", "admin-dialog-error"));

        var actions = el("div", "admin-dialog-actions");
        var cancel = el("button", "button button--secondary admin-dialog-cancel");
        cancel.type = "submit";
        cancel.value = "cancel";
        cancel.appendChild(el("span", "button-label", "Vazgeç"));
        var ok = el("button", "button button--primary admin-dialog-ok");
        ok.type = "submit";
        ok.value = "confirm";
        ok.appendChild(el("span", "button-label", "Tamam"));
        actions.appendChild(cancel);
        actions.appendChild(ok);
        form.appendChild(actions);

        // Şifre alanı varken geçersizse pencere kapanmaz.
        form.addEventListener("submit", function (e) {
            var box = dlg.querySelector(".admin-dialog-secret");
            var submitter = e.submitter;
            if (box.hidden || !submitter || submitter.value !== "confirm") {
                return;
            }
            var v = dlg.querySelector(".admin-secret-input").value;
            if (v.length < 6 || v.length > 72) {
                e.preventDefault();
                var err = dlg.querySelector(".admin-dialog-error");
                err.textContent = "Şifre en az 6 karakter olmalı.";
                err.hidden = false;
            }
        });

        dlg.appendChild(form);
        document.body.appendChild(dlg);
    }

    // options: title, message, confirmLabel, cancelLabel, passwordInput (true: şifre alanı gösterilir)
    // Vazgeçilirse null; onaylanırsa true, şifre alanı varsa yazılan şifre döner. Alan kapanırken temizlenir.
    function openDialog(options) {
        return new Promise(function (resolve) {
            if (!dlg) {
                buildDialog();
            }
            var input = dlg.querySelector(".admin-secret-input");
            var secretBox = dlg.querySelector(".admin-dialog-secret");
            var cancel = dlg.querySelector(".admin-dialog-cancel");
            var ok = dlg.querySelector(".admin-dialog-ok");
            dlg.querySelector(".admin-dialog-title").textContent = options.title;
            dlg.querySelector(".admin-dialog-message").textContent = options.message;
            ok.querySelector(".button-label").textContent = options.confirmLabel || "Tamam";
            cancel.querySelector(".button-label").textContent = options.cancelLabel || "Vazgeç";
            cancel.hidden = options.cancelLabel === null;
            var errBox = dlg.querySelector(".admin-dialog-error");
            errBox.textContent = "";
            errBox.hidden = true;
            input.value = "";
            secretBox.hidden = !options.passwordInput;
            dlg.returnValue = "";
            var onClose = function () {
                dlg.removeEventListener("close", onClose);
                var value = input.value;
                input.value = ""; // şifre DOM'dan silinir
                secretBox.hidden = true;
                if (dlg.returnValue !== "confirm") {
                    resolve(null);
                    return;
                }
                resolve(options.passwordInput ? value : true);
            };
            dlg.addEventListener("close", onClose);
            dlg.showModal();
            if (options.passwordInput) {
                input.focus();
            }
        });
    }

    /* ---------- Şifre değiştirme ---------- */
    // Admin yeni şifreyi kendisi yazar (ya da "Üret" ile rastgele doldurur).
    function randomPassword() {
        var chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
        var limit = 256 - (256 % chars.length);
        var out = "";
        var buf = new Uint8Array(1);
        while (out.length < 12) {
            global.crypto.getRandomValues(buf);
            if (buf[0] < limit) {
                out += chars.charAt(buf[0] % chars.length);
            }
        }
        return /[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out) ? out : randomPassword();
    }

    function resetPassword(r) {
        if (busy || !r.user_id) {
            return;
        }
        var name = displayName(r);
        var who = r.username && String(r.username) !== name ? name + " (" + r.username + ")" : name;
        openDialog({
            title: "Şifreyi değiştir",
            message:
                who +
                " için yeni şifreyi yaz (en az 6 karakter). Mevcut şifresi geçersiz olacak. " +
                "Kullanıcı giriş yaptıktan sonra Hesabım penceresinden şifresini değiştirebilir.",
            confirmLabel: "Şifreyi değiştir",
            cancelLabel: "Vazgeç",
            passwordInput: true,
        }).then(function (pass) {
            if (!pass) {
                return;
            }
            setBusy(true);
            callFunction({ action: "reset_password", user_id: r.user_id, password: pass }).then(function (res) {
                pass = null;
                setBusy(false);
                if (!res.ok) {
                    toast(res.message, "error");
                    return;
                }
                toast("Şifre değiştirildi.", "success");
                closeSheet();
                load();
            });
        });
    }

    /* ---------- Ad-soyad değiştirme ---------- */
    var NAME_MAX = 40; // storage.js'teki NAME_MAX ile aynı; sunucu da aynı sınırı uygular
    var nameDlg = null; // ad-soyad değiştirme penceresi (<dialog>), ilk kullanımda kurulur

    function cleanNamePart(raw) {
        return String(raw || "")
            .replace(/\s+/g, " ")
            .trim();
    }

    function nameFieldError(first, last) {
        if (!first) {
            return "Ad boş olamaz.";
        }
        if (!last) {
            return "Soyad boş olamaz.";
        }
        if (first.length > NAME_MAX || last.length > NAME_MAX) {
            return "Ad ve soyad en fazla " + NAME_MAX + " karakter olabilir.";
        }
        return null;
    }

    function buildNameDialog() {
        nameDlg = el("dialog", "admin-dialog admin-name-dialog");
        var form = el("form", "admin-dialog-form");
        form.method = "dialog";
        form.setAttribute("novalidate", "");
        form.appendChild(el("h2", "admin-dialog-title", "Ad-soyadı değiştir"));
        form.appendChild(el("p", "admin-dialog-message admin-name-message"));

        function addField(label, cls) {
            var f = el("label", "field");
            f.appendChild(el("span", "field-label", label));
            var input = el("input", "field-input " + cls);
            input.type = "text";
            input.maxLength = NAME_MAX;
            input.setAttribute("autocomplete", "off");
            input.setAttribute("spellcheck", "false");
            f.appendChild(input);
            form.appendChild(f);
            return input;
        }
        var firstInput = addField("Ad", "admin-name-first");
        var lastInput = addField("Soyad", "admin-name-last");

        form.appendChild(el("p", "admin-dialog-error"));

        var actions = el("div", "admin-dialog-actions");
        var cancel = el("button", "button button--secondary admin-dialog-cancel");
        cancel.type = "submit";
        cancel.value = "cancel";
        cancel.appendChild(el("span", "button-label", "Vazgeç"));
        var ok = el("button", "button button--primary admin-dialog-ok");
        ok.type = "submit";
        ok.value = "confirm";
        ok.appendChild(el("span", "button-label", "Kaydet"));
        actions.appendChild(cancel);
        actions.appendChild(ok);
        form.appendChild(actions);

        // Enter, "Vazgeç"i değil onay düğmesini tetikler.
        [firstInput, lastInput].forEach(function (inp) {
            inp.addEventListener("keydown", function (e) {
                if (e.key === "Enter") {
                    e.preventDefault();
                    ok.click();
                }
            });
        });

        // Ad ya da soyad boşsa / çok uzunsa pencere kapanmaz.
        form.addEventListener("submit", function (e) {
            var submitter = e.submitter;
            if (!submitter || submitter.value !== "confirm") {
                return;
            }
            var message = nameFieldError(cleanNamePart(firstInput.value), cleanNamePart(lastInput.value));
            if (message) {
                e.preventDefault();
                var err = nameDlg.querySelector(".admin-dialog-error");
                err.textContent = message;
                err.hidden = false;
            }
        });

        nameDlg.appendChild(form);
        document.body.appendChild(nameDlg);
    }

    // Vazgeçilirse null; onaylanırsa { first, last } döner.
    function openNameDialog(who) {
        return new Promise(function (resolve) {
            if (!nameDlg) {
                buildNameDialog();
            }
            var firstInput = nameDlg.querySelector(".admin-name-first");
            var lastInput = nameDlg.querySelector(".admin-name-last");
            var errBox = nameDlg.querySelector(".admin-dialog-error");
            nameDlg.querySelector(".admin-name-message").textContent =
                who + " için yeni ad ve soyadı yaz. Değişiklik kullanıcının uygulamasına da yansır; kullanıcı kendi Ayarlar'ından yeniden değiştirirse son değişiklik geçerli olur.";
            firstInput.value = "";
            lastInput.value = "";
            errBox.textContent = "";
            errBox.hidden = true;
            nameDlg.returnValue = "";
            var onClose = function () {
                nameDlg.removeEventListener("close", onClose);
                var result =
                    nameDlg.returnValue === "confirm"
                        ? { first: cleanNamePart(firstInput.value), last: cleanNamePart(lastInput.value) }
                        : null;
                resolve(result);
            };
            nameDlg.addEventListener("close", onClose);
            nameDlg.showModal();
            firstInput.focus();
        });
    }

    function renameUser(r) {
        if (busy || !r.user_id) {
            return;
        }
        var name = displayName(r);
        var who = r.username && String(r.username) !== name ? name + " (" + r.username + ")" : name;
        openNameDialog(who).then(function (v) {
            if (!v) {
                return;
            }
            setBusy(true);
            callFunction({ action: "update_full_name", user_id: r.user_id, first_name: v.first, last_name: v.last }).then(
                function (res) {
                    setBusy(false);
                    if (!res.ok) {
                        toast(res.message, "error");
                        return;
                    }
                    toast("Ad-soyad güncellendi.", "success");
                    closeSheet();
                    load();
                }
            );
        });
    }

    /* ---------- Bildirim Merkezi ---------- */
    // Sunucu (send_notification) aynı sınırları uygular; burada yalnızca erken uyarı verilir.
    var NOTIFY_TITLE_MAX = 80;
    var NOTIFY_MESSAGE_MAX = 500;

    function cleanNotifyTitle(raw) {
        return String(raw || "")
            .replace(/\s+/g, " ")
            .trim();
    }

    function cleanNotifyMessage(raw) {
        return String(raw || "")
            .replace(/\r\n?/g, "\n")
            .trim();
    }

    function charCount(text) {
        return Array.from(text).length;
    }

    function notifyFieldError(title, message) {
        if (!title) {
            return "Başlık boş olamaz.";
        }
        if (!message) {
            return "Mesaj boş olamaz.";
        }
        if (charCount(title) > NOTIFY_TITLE_MAX) {
            return "Başlık en fazla " + NOTIFY_TITLE_MAX + " karakter olabilir.";
        }
        if (charCount(message) > NOTIFY_MESSAGE_MAX) {
            return "Mesaj en fazla " + NOTIFY_MESSAGE_MAX + " karakter olabilir.";
        }
        return null;
    }

    // Kullanıcı listesinin altındaki kart: hedef (@herkes ya da bir/daha fazla @kullanıcı), başlık, mesaj.
    function buildNotifyCard() {
        var card = el("section", "card admin-notify-card");
        var head = el("header", "card-header");
        head.appendChild(el("h2", "card-header-title", "Bildirim Merkezi"));
        card.appendChild(head);

        var body = el("div", "card-body admin-notify-body");
        body.appendChild(
            el(
                "p",
                "admin-notify-intro",
                "Kullanıcılara pop-up bildirim gönder. Kullanıcılar uygulamayı açtığında ya da en geç yaklaşık 1 dakika içinde görür; gönderilen bildirim geri alınamaz."
            )
        );

        var targets = []; // { all: true } ya da { user_id, name, username }; "@herkes" ile kullanıcılar birlikte seçilemez
        var options = []; // listede şu an gösterilen seçenekler
        var activeIndex = -1;
        var open = false;

        function hasAll() {
            return targets.length === 1 && targets[0].all === true;
        }

        function isSelected(userId) {
            return targets.some(function (t) {
                return t.user_id === userId;
            });
        }

        /* --- Kime --- */
        var targetField = el("div", "field admin-notify-target");
        targetField.appendChild(el("span", "field-label", "Kime"));
        var box = el("div", "admin-notify-box");
        var chipsEl = el("div", "admin-notify-chips");
        var input = el("input", "admin-notify-input");
        input.type = "text";
        input.placeholder = "@ yaz: @herkes ya da @kullanıcı";
        input.setAttribute("autocomplete", "off");
        input.setAttribute("autocapitalize", "off");
        input.setAttribute("spellcheck", "false");
        input.setAttribute("role", "combobox");
        input.setAttribute("aria-label", "Bildirim hedefi");
        input.setAttribute("aria-autocomplete", "list");
        input.setAttribute("aria-expanded", "false");
        box.appendChild(chipsEl);
        box.appendChild(input);
        targetField.appendChild(box);
        var suggest = el("ul", "admin-notify-suggest");
        suggest.setAttribute("role", "listbox");
        suggest.hidden = true;
        targetField.appendChild(suggest);
        body.appendChild(targetField);

        /* --- Başlık ve mesaj --- */
        var titleField = el("label", "field");
        titleField.appendChild(el("span", "field-label", "Başlık"));
        var titleInput = el("input", "field-input admin-notify-title");
        titleInput.type = "text";
        titleInput.maxLength = NOTIFY_TITLE_MAX;
        titleInput.setAttribute("autocomplete", "off");
        titleInput.setAttribute("spellcheck", "false");
        titleField.appendChild(titleInput);
        var titleCount = el("span", "admin-notify-count");
        titleField.appendChild(titleCount);
        body.appendChild(titleField);

        var msgField = el("label", "field");
        msgField.appendChild(el("span", "field-label", "Mesaj"));
        var msgInput = el("textarea", "field-input admin-notify-message");
        msgInput.rows = 5;
        msgInput.maxLength = NOTIFY_MESSAGE_MAX;
        msgInput.setAttribute("autocomplete", "off");
        msgField.appendChild(msgInput);
        var msgCount = el("span", "admin-notify-count");
        msgField.appendChild(msgCount);
        body.appendChild(msgField);

        var errEl = el("p", "admin-notify-error");
        errEl.setAttribute("role", "alert");
        errEl.hidden = true;
        body.appendChild(errEl);

        var actions = el("div", "admin-notify-actions");
        notifySendBtn = el("button", "button button--primary");
        notifySendBtn.type = "button";
        var sendIcon = svgIcon("button-icon", "hi-sent");
        sendIcon.setAttribute("aria-hidden", "true");
        notifySendBtn.appendChild(sendIcon);
        notifySendBtn.appendChild(el("span", "button-label", "Gönder"));
        actions.appendChild(notifySendBtn);
        body.appendChild(actions);

        card.appendChild(body);

        function updateCounts() {
            titleCount.textContent = charCount(titleInput.value) + " / " + NOTIFY_TITLE_MAX;
            msgCount.textContent = charCount(msgInput.value) + " / " + NOTIFY_MESSAGE_MAX;
        }

        function showError(message) {
            errEl.textContent = message;
            errEl.hidden = !message;
        }

        /* --- Hedef etiketleri --- */
        function chipLabel(t) {
            return t.all ? "@herkes" : "@" + (t.username || t.name);
        }

        function drawChips() {
            chipsEl.textContent = "";
            targets.forEach(function (t) {
                var chip = el("span", "admin-notify-chip" + (t.all ? " admin-notify-chip--all" : ""));
                if (!t.all && t.name) {
                    chip.title = t.name;
                }
                chip.appendChild(el("span", "admin-notify-chip-label", chipLabel(t)));
                var rm = el("button", "admin-notify-chip-remove");
                rm.type = "button";
                rm.setAttribute("aria-label", chipLabel(t) + " hedefini kaldır");
                var x = svgIcon("", "hi-cancel-01");
                x.setAttribute("aria-hidden", "true");
                rm.appendChild(x);
                rm.addEventListener("click", function () {
                    targets = targets.filter(function (other) {
                        return other !== t;
                    });
                    drawChips();
                    renderSuggest();
                    input.focus();
                });
                chip.appendChild(rm);
                chipsEl.appendChild(chip);
            });
        }

        /* --- Öneri listesi --- */
        function buildOptions() {
            var q = fold(String(input.value || "").replace(/^\s*@/, "").trim());
            var list = [];
            if (!hasAll() && (!q || "herkes".indexOf(q) !== -1)) {
                list.push({ all: true });
            }
            if (rows) {
                rows
                    .filter(function (r) {
                        return (
                            r.user_id &&
                            !isSelected(r.user_id) &&
                            (!q || fold((r.full_name || "") + " " + (r.username || "")).indexOf(q) !== -1)
                        );
                    })
                    .map(function (r) {
                        return {
                            user_id: r.user_id,
                            name: displayName(r),
                            username: String(r.username || ""),
                            disabled: !!states && states[r.user_id] === true,
                        };
                    })
                    .sort(function (a, b) {
                        return a.name.localeCompare(b.name, "tr");
                    })
                    .forEach(function (o) {
                        list.push(o);
                    });
            }
            return list;
        }

        function setOpen(on) {
            open = on;
            suggest.hidden = !on;
            input.setAttribute("aria-expanded", on ? "true" : "false");
        }

        function highlight(index) {
            activeIndex = index;
            var items = suggest.querySelectorAll(".admin-notify-option");
            Array.prototype.forEach.call(items, function (li, i) {
                var on = i === index;
                li.classList.toggle("admin-notify-option--active", on);
                li.setAttribute("aria-selected", on ? "true" : "false");
                if (on && typeof li.scrollIntoView === "function") {
                    li.scrollIntoView({ block: "nearest" });
                }
            });
        }

        function renderSuggest() {
            options = buildOptions();
            suggest.textContent = "";
            if (rows === null) {
                suggest.appendChild(el("li", "admin-notify-empty", "Kullanıcılar yükleniyor…"));
            } else if (!options.length) {
                suggest.appendChild(el("li", "admin-notify-empty", "Eşleşen kullanıcı yok"));
            } else {
                options.forEach(function (o, i) {
                    var li = el("li", "admin-notify-option");
                    li.setAttribute("role", "option");
                    li.setAttribute("aria-selected", "false");
                    if (o.all) {
                        li.appendChild(el("span", "admin-notify-option-name", "@herkes"));
                        li.appendChild(el("span", "admin-notify-option-meta", "Tüm kullanıcılar"));
                    } else {
                        li.appendChild(el("span", "admin-notify-option-name", o.name));
                        if (o.username) {
                            li.appendChild(el("span", "admin-notify-option-meta", "@" + o.username));
                        }
                        if (o.disabled) {
                            li.appendChild(el("span", "admin-notify-option-meta", "(devre dışı)"));
                        }
                    }
                    li.addEventListener("click", function () {
                        choose(options[i]);
                    });
                    suggest.appendChild(li);
                });
            }
            var q = String(input.value || "").replace(/^\s*@/, "").trim();
            highlight(q && options.length ? 0 : -1);
        }

        // "@herkes" seçilince kullanıcı etiketleri silinir, bir kullanıcı seçilince "@herkes" kalkar:
        // "herkes" zaten hepsini kapsar, birlikte olsa bazı kullanıcılar bildirimi iki kez alırdı.
        function choose(o) {
            if (!o) {
                return;
            }
            if (o.all) {
                targets = [{ all: true }];
            } else {
                targets = targets
                    .filter(function (t) {
                        return !t.all;
                    })
                    .concat([{ user_id: o.user_id, name: o.name, username: o.username }]);
            }
            input.value = "";
            showError("");
            drawChips();
            setOpen(true);
            renderSuggest();
            input.focus();
        }

        input.addEventListener("focus", function () {
            setOpen(true);
            renderSuggest();
        });
        input.addEventListener("input", function () {
            showError("");
            setOpen(true);
            renderSuggest();
        });
        input.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (!open) {
                    setOpen(true);
                    renderSuggest();
                }
                if (options.length) {
                    var step = e.key === "ArrowDown" ? 1 : -1;
                    highlight((activeIndex + step + options.length) % options.length);
                }
            } else if (e.key === "Enter") {
                e.preventDefault();
                if (activeIndex >= 0 && options[activeIndex]) {
                    choose(options[activeIndex]);
                    return;
                }
                // Kullanıcı adı tam yazıldıysa seç; eşleşme yoksa hiçbir şey yapma.
                var typed = fold(String(input.value || "").replace(/^\s*@/, "").trim());
                if (typed) {
                    var exact = options.filter(function (o) {
                        return o.all ? typed === "herkes" : fold(o.username) === typed;
                    });
                    if (exact.length === 1) {
                        choose(exact[0]);
                    }
                }
            } else if (e.key === "Escape") {
                if (open) {
                    e.preventDefault();
                    setOpen(false);
                }
            } else if (e.key === "Backspace" && !input.value && targets.length) {
                targets.pop();
                drawChips();
                renderSuggest();
            }
        });
        // Liste dışına odaklanınca liste kapanır (listeye dokunmak girişten odağı almaz).
        targetField.addEventListener("focusout", function (e) {
            if (!targetField.contains(e.relatedTarget)) {
                setOpen(false);
            }
        });
        suggest.addEventListener("mousedown", function (e) {
            e.preventDefault();
        });
        box.addEventListener("click", function () {
            input.focus();
        });

        titleInput.addEventListener("input", function () {
            updateCounts();
            showError("");
        });
        msgInput.addEventListener("input", function () {
            updateCounts();
            showError("");
        });
        // Başlıkta Enter göndermez (yanlışlıkla gönderimi önler); mesajda Enter satır sonu ekler.
        titleInput.addEventListener("keydown", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                msgInput.focus();
            }
        });

        function resetForm() {
            targets = [];
            input.value = "";
            titleInput.value = "";
            msgInput.value = "";
            drawChips();
            setOpen(false);
            updateCounts();
            showError("");
        }

        function submit() {
            if (busy) {
                return;
            }
            var title = cleanNotifyTitle(titleInput.value);
            var message = cleanNotifyMessage(msgInput.value);
            if (!targets.length) {
                showError("En az bir hedef seç.");
                input.focus();
                return;
            }
            var problem = notifyFieldError(title, message);
            if (problem) {
                showError(problem);
                return;
            }
            showError("");
            var toAll = hasAll();
            var send = function () {
                setBusy(true);
                var payload = { action: "send_notification", title: title, message: message };
                if (toAll) {
                    payload.all = true;
                } else {
                    payload.user_ids = targets.map(function (t) {
                        return t.user_id;
                    });
                }
                callFunction(payload).then(function (res) {
                    setBusy(false);
                    if (!res.ok) {
                        // Gönderilemezse form olduğu gibi kalır, yazılanlar kaybolmaz.
                        toast(res.message, "error");
                        return;
                    }
                    toast("Gönderildi.", "success");
                    resetForm();
                });
            };
            if (toAll) {
                // Toplu gönderim geri alınamaz: onay penceresi.
                openDialog({
                    title: "Herkese gönder",
                    message: "Bildirim tüm kullanıcılara gösterilecek ve geri alınamaz. Kendi hesabında görünmez.",
                    confirmLabel: "Gönder",
                    cancelLabel: "Vazgeç",
                }).then(function (ok) {
                    if (ok) {
                        send();
                    }
                });
            } else {
                send();
            }
        }
        notifySendBtn.addEventListener("click", submit);

        // Öneriler kartındaki "Yanıtla": hedefi o kullanıcıya ayarlar (tek hedef), kartı görünür kılar, başlığa odaklanır.
        notifyApi = {
            setTarget: function (t) {
                if (!t || !t.user_id) {
                    return;
                }
                targets = [{ user_id: t.user_id, name: t.name, username: t.username }];
                input.value = "";
                showError("");
                drawChips();
                setOpen(false);
                if (typeof card.scrollIntoView === "function") {
                    card.scrollIntoView({ block: "start" });
                }
                titleInput.focus({ preventScroll: true });
            },
        };

        drawChips();
        updateCounts();
        return card;
    }

    /* ---------- Öneriler (kullanıcıdan admine) ---------- */
    // Veri yalnızca Edge Function'dan gelir (list_feedback / update_feedback / delete_feedback); tablo tarayıcıdan okunmaz.
    // Kullanıcı metinleri her yerde textContent ile basılır, HTML olarak yorumlanmaz.
    var FEEDBACK_KINDS = [
        ["oneri", "Öneri"],
        ["hata", "Hata bildirimi"],
        ["urun", "Ürün isteği"],
    ];
    var FEEDBACK_STATUSES = [
        ["yeni", "Yeni"],
        ["okundu", "Okundu"],
        ["tamamlandi", "Tamamlandı"],
    ];
    var FEEDBACK_STATUS_BADGE = { yeni: "warning", okundu: "neutral", tamamlandi: "success" };
    var FEEDBACK_PREVIEW_MAX = 140;
    var feedbackItems = null; // null: henüz yüklenmedi
    var feedbackNewCount = 0;
    var feedbackTruncated = false;
    var feedbackLoading = false;
    var feedbackFailed = false;
    var feedbackErrorShown = false;
    var feedbackKindFilter = "all";
    var feedbackStatusFilter = "all";
    var feedbackListEl = null;
    var feedbackSummaryEl = null;
    var feedbackRefreshBtn = null;
    var feedbackClearBtn = null;
    var feedbackKindSeg = null;
    var feedbackStatusSeg = null;
    var feedbackDlg = null; // öneri ayrıntı penceresi (<dialog>), ilk kullanımda kurulur
    var feedbackRefs = null;
    var feedbackOpenId = null;

    function labelOf(list, value) {
        for (var i = 0; i < list.length; i++) {
            if (list[i][0] === value) {
                return list[i][1];
            }
        }
        return String(value || "—");
    }

    function userRowFor(userId) {
        if (!rows) {
            return null;
        }
        for (var i = 0; i < rows.length; i++) {
            if (rows[i] && rows[i].user_id === userId) {
                return rows[i];
            }
        }
        return null;
    }

    function feedbackWho(item) {
        var full = String(item.full_name || "").trim();
        if (full) {
            return full;
        }
        var r = userRowFor(item.user_id);
        var uname = r ? String(r.username || "").trim() : "";
        return uname || "Bilinmeyen kullanıcı";
    }

    function feedbackUsername(item) {
        var r = userRowFor(item.user_id);
        return r ? String(r.username || "").trim() : "";
    }

    function feedbackPreview(message) {
        var flat = String(message || "")
            .replace(/\s+/g, " ")
            .trim();
        var chars = Array.from(flat);
        return chars.length > FEEDBACK_PREVIEW_MAX ? chars.slice(0, FEEDBACK_PREVIEW_MAX).join("") + "…" : flat;
    }

    function findFeedback(id) {
        if (!feedbackItems) {
            return null;
        }
        for (var i = 0; i < feedbackItems.length; i++) {
            if (feedbackItems[i].id === id) {
                return feedbackItems[i];
            }
        }
        return null;
    }

    function applyFeedbackState() {
        if (feedbackRefreshBtn) {
            feedbackRefreshBtn.disabled = busy || feedbackLoading;
        }
        if (feedbackClearBtn) {
            feedbackClearBtn.disabled = busy || feedbackLoading || completedFeedbackCount() === 0;
        }
        if (feedbackRefs) {
            var statusButtons = feedbackRefs.statusSeg.querySelectorAll(".segmented-button");
            Array.prototype.forEach.call(statusButtons, function (b) {
                b.disabled = busy;
            });
            feedbackRefs.del.disabled = busy;
            feedbackRefs.reply.disabled = busy;
        }
    }

    // Filtre düğmeleri: app.js belge düzeyinde .segmented-button tıklamalarını dinler,
    // buradaki tıklamalar ona ulaşıp başka ayarları değiştirmesin.
    function buildFeedbackSeg(ariaLabel, options, getValue, setValue) {
        var seg = el("div", "segmented admin-segmented");
        seg.setAttribute("role", "group");
        seg.setAttribute("aria-label", ariaLabel);
        options.forEach(function (o) {
            var b = el("button", "segmented-button", o[1]);
            b.type = "button";
            b.setAttribute("data-value", o[0]);
            seg.appendChild(b);
        });
        function sync() {
            Array.prototype.forEach.call(seg.querySelectorAll(".segmented-button"), function (b) {
                var on = b.getAttribute("data-value") === getValue();
                b.classList.toggle("segmented-button--active", on);
                b.setAttribute("aria-pressed", on ? "true" : "false");
            });
        }
        seg.addEventListener("click", function (e) {
            e.stopPropagation();
            var b = e.target.closest(".segmented-button");
            if (!b || b.disabled) {
                return;
            }
            setValue(b.getAttribute("data-value"));
            sync();
        });
        sync();
        return { el: seg, sync: sync };
    }

    function resetFeedbackFilters() {
        feedbackKindFilter = "all";
        feedbackStatusFilter = "all";
        if (feedbackKindSeg) {
            feedbackKindSeg.sync();
        }
        if (feedbackStatusSeg) {
            feedbackStatusSeg.sync();
        }
    }

    function completedFeedbackCount() {
        return (feedbackItems || []).filter(function (it) {
            return it.status === "tamamlandi";
        }).length;
    }

    function loadFeedback(manual) {
        if (feedbackLoading) {
            return;
        }
        feedbackLoading = true;
        applyFeedbackState();
        if (feedbackItems === null) {
            drawFeedback();
        }
        callFunction({ action: "list_feedback" }).then(function (res) {
            feedbackLoading = false;
            applyFeedbackState();
            if (!res.ok || !res.data || !Array.isArray(res.data.items)) {
                feedbackFailed = feedbackItems === null;
                if (active && (manual === true || !feedbackErrorShown)) {
                    feedbackErrorShown = true;
                    toast(res.message || GENERIC_ERROR, "error");
                }
                drawFeedback();
                return;
            }
            feedbackFailed = false;
            feedbackErrorShown = false;
            feedbackItems = res.data.items;
            feedbackNewCount = Number(res.data.new_count) || 0;
            feedbackTruncated = res.data.truncated === true;
            drawFeedback();
            syncFeedbackDialog();
        });
    }

    function feedbackVisible() {
        var list = (feedbackItems || []).filter(function (it) {
            return (
                (feedbackKindFilter === "all" || it.kind === feedbackKindFilter) &&
                (feedbackStatusFilter === "all" || it.status === feedbackStatusFilter)
            );
        });
        // Yeniler üstte; kendi içinde sunucudan gelen sıra (yeniden eskiye) korunur.
        var fresh = list.filter(function (it) {
            return it.status === "yeni";
        });
        var rest = list.filter(function (it) {
            return it.status !== "yeni";
        });
        return fresh.concat(rest);
    }

    function buildFeedbackRow(item) {
        var row = el("div", "admin-feedback-row" + (item.status === "yeni" ? " admin-feedback-row--new" : ""));

        var open = el("button", "admin-feedback-open");
        open.type = "button";
        var top = el("span", "admin-feedback-top");
        top.appendChild(el("span", "status-badge status-badge--neutral", labelOf(FEEDBACK_KINDS, item.kind)));
        top.appendChild(
            el(
                "span",
                "status-badge status-badge--" + (FEEDBACK_STATUS_BADGE[item.status] || "neutral"),
                labelOf(FEEDBACK_STATUSES, item.status)
            )
        );
        top.appendChild(el("span", "admin-feedback-date", formatDateTime(item.created_at)));
        open.appendChild(top);
        open.appendChild(el("span", "admin-feedback-who", feedbackWho(item)));
        open.appendChild(el("span", "admin-feedback-preview", feedbackPreview(item.message)));
        open.addEventListener("click", function () {
            openFeedbackDialog(item.id);
        });
        row.appendChild(open);

        var reply = el("button", "button button--secondary button--small admin-feedback-reply");
        reply.type = "button";
        var icon = svgIcon("button-icon", "hi-sent");
        icon.setAttribute("aria-hidden", "true");
        reply.appendChild(icon);
        reply.appendChild(el("span", "button-label", "Yanıtla"));
        reply.setAttribute("aria-label", feedbackWho(item) + " kullanıcısına yanıtla");
        reply.addEventListener("click", function () {
            replyToFeedback(item);
        });
        row.appendChild(reply);
        return row;
    }

    function drawFeedback() {
        if (!feedbackListEl) {
            return;
        }
        feedbackListEl.textContent = "";
        feedbackSummaryEl.textContent = "";
        applyFeedbackState();
        if (feedbackItems === null) {
            feedbackListEl.appendChild(
                feedbackFailed
                    ? emptyState("Öneriler yüklenemedi", "Yenile düğmesiyle tekrar dene.")
                    : emptyState("Yükleniyor…")
            );
            return;
        }
        feedbackSummaryEl.textContent = feedbackNewCount + " yeni / " + feedbackItems.length + " öneri";
        var list = feedbackVisible();
        if (!list.length) {
            feedbackListEl.appendChild(
                feedbackItems.length
                    ? emptyState("Eşleşen öneri yok", "Filtreleri değiştirmeyi dene.")
                    : emptyState("Henüz öneri yok", "Kullanıcılar Ayarlar sayfasından öneri gönderdiğinde burada görünür.")
            );
        } else {
            var wrap = el("div", "admin-feedback-list");
            list.forEach(function (item) {
                wrap.appendChild(buildFeedbackRow(item));
            });
            feedbackListEl.appendChild(wrap);
        }
        if (feedbackTruncated) {
            feedbackListEl.appendChild(el("p", "admin-feedback-note", "En yeni " + feedbackItems.length + " öneri gösteriliyor."));
        }
    }

    /* --- Ayrıntı penceresi --- */
    function buildFeedbackDialog() {
        feedbackDlg = el("dialog", "admin-dialog admin-feedback-dialog");
        feedbackDlg.setAttribute("aria-labelledby", "admin-feedback-title");
        var box = el("div", "admin-dialog-form");
        var title = el("h2", "admin-dialog-title");
        title.id = "admin-feedback-title";
        var meta = el("p", "admin-feedback-meta");
        var message = el("p", "admin-feedback-message");

        var statusField = el("div", "field admin-feedback-status-field");
        statusField.appendChild(el("span", "field-label", "Durum"));
        var statusSeg = el("div", "segmented admin-feedback-status-seg");
        statusSeg.setAttribute("role", "group");
        statusSeg.setAttribute("aria-label", "Öneri durumu");
        FEEDBACK_STATUSES.forEach(function (o) {
            var b = el("button", "segmented-button", o[1]);
            b.type = "button";
            b.setAttribute("data-value", o[0]);
            statusSeg.appendChild(b);
        });
        statusSeg.addEventListener("click", function (e) {
            e.stopPropagation();
            var b = e.target.closest(".segmented-button");
            if (!b || b.disabled) {
                return;
            }
            setFeedbackStatus(feedbackOpenId, b.getAttribute("data-value"));
        });
        statusField.appendChild(statusSeg);

        var actions = el("div", "admin-dialog-actions admin-feedback-actions");
        var del = el("button", "button button--danger admin-feedback-delete");
        del.type = "button";
        var delIcon = svgIcon("button-icon", "hi-delete-02");
        delIcon.setAttribute("aria-hidden", "true");
        del.appendChild(delIcon);
        del.appendChild(el("span", "button-label", "Sil"));
        del.addEventListener("click", function () {
            deleteFeedbackItem(feedbackOpenId);
        });
        var reply = el("button", "button button--primary");
        reply.type = "button";
        var replyIcon = svgIcon("button-icon", "hi-sent");
        replyIcon.setAttribute("aria-hidden", "true");
        reply.appendChild(replyIcon);
        reply.appendChild(el("span", "button-label", "Yanıtla"));
        reply.addEventListener("click", function () {
            var item = findFeedback(feedbackOpenId);
            if (item) {
                replyToFeedback(item);
            }
        });
        var close = el("button", "button button--secondary");
        close.type = "button";
        close.appendChild(el("span", "button-label", "Kapat"));
        close.addEventListener("click", closeFeedbackDialog);
        actions.appendChild(del);
        actions.appendChild(close);
        actions.appendChild(reply);

        box.appendChild(title);
        box.appendChild(meta);
        box.appendChild(message);
        box.appendChild(statusField);
        box.appendChild(actions);
        feedbackDlg.appendChild(box);
        feedbackDlg.addEventListener("close", function () {
            feedbackOpenId = null;
        });
        document.body.appendChild(feedbackDlg);
        feedbackRefs = { title: title, meta: meta, message: message, statusSeg: statusSeg, del: del, reply: reply };
    }

    function syncFeedbackDialog() {
        if (!feedbackDlg || !feedbackDlg.open) {
            return;
        }
        var item = findFeedback(feedbackOpenId);
        if (!item) {
            closeFeedbackDialog();
            return;
        }
        feedbackRefs.title.textContent = labelOf(FEEDBACK_KINDS, item.kind);
        var who = feedbackWho(item);
        var uname = feedbackUsername(item);
        feedbackRefs.meta.textContent = who + (uname && uname !== who ? " (@" + uname + ")" : "") + " · " + formatDateTime(item.created_at);
        feedbackRefs.message.textContent = String(item.message || "");
        Array.prototype.forEach.call(feedbackRefs.statusSeg.querySelectorAll(".segmented-button"), function (b) {
            var on = b.getAttribute("data-value") === item.status;
            b.classList.toggle("segmented-button--active", on);
            b.setAttribute("aria-pressed", on ? "true" : "false");
        });
        applyFeedbackState();
    }

    function openFeedbackDialog(id) {
        if (!findFeedback(id)) {
            return;
        }
        if (!feedbackDlg) {
            buildFeedbackDialog();
        }
        feedbackOpenId = id;
        if (!feedbackDlg.open) {
            feedbackDlg.showModal();
        }
        syncFeedbackDialog();
    }

    function closeFeedbackDialog() {
        if (feedbackDlg && feedbackDlg.open) {
            feedbackDlg.close();
        }
        feedbackOpenId = null;
    }

    function setFeedbackStatus(id, status) {
        var item = findFeedback(id);
        if (busy || !item || item.status === status) {
            return;
        }
        setBusy(true);
        callFunction({ action: "update_feedback", id: id, status: status }).then(function (res) {
            setBusy(false);
            if (!res.ok) {
                toast(res.message, "error");
                loadFeedback(false);
                return;
            }
            if (item.status === "yeni" && status !== "yeni") {
                feedbackNewCount = Math.max(0, feedbackNewCount - 1);
            } else if (item.status !== "yeni" && status === "yeni") {
                feedbackNewCount += 1;
            }
            item.status = status;
            toast("Durum güncellendi.", "success");
            drawFeedback();
            syncFeedbackDialog();
        });
    }

    function deleteFeedbackItem(id) {
        var item = findFeedback(id);
        if (busy || !item) {
            return;
        }
        openDialog({
            title: "Öneriyi sil",
            message: "Bu öneri kalıcı olarak silinecek ve geri alınamaz.",
            confirmLabel: "Sil",
            cancelLabel: "Vazgeç",
        }).then(function (ok) {
            if (!ok) {
                return;
            }
            setBusy(true);
            callFunction({ action: "delete_feedback", id: id }).then(function (res) {
                setBusy(false);
                if (!res.ok) {
                    toast(res.message, "error");
                    loadFeedback(false);
                    return;
                }
                feedbackItems = feedbackItems.filter(function (it) {
                    return it.id !== id;
                });
                if (item.status === "yeni") {
                    feedbackNewCount = Math.max(0, feedbackNewCount - 1);
                }
                closeFeedbackDialog();
                toast("Öneri silindi.", "success");
                drawFeedback();
            });
        });
    }

    // Durumu "Tamamlandı" olan tüm önerileri sunucuda tek işlemle siler (liste 500 kayıtla sınırlı olsa da hepsini kapsar).
    function clearCompletedFeedback() {
        if (busy || completedFeedbackCount() === 0) {
            return;
        }
        openDialog({
            title: "Tamamlananları sil",
            message: "Durumu Tamamlandı olan tüm öneriler kalıcı olarak silinecek ve geri alınamaz.",
            confirmLabel: "Sil",
            cancelLabel: "Vazgeç",
        }).then(function (ok) {
            if (!ok) {
                return;
            }
            setBusy(true);
            callFunction({ action: "delete_completed_feedback" }).then(function (res) {
                setBusy(false);
                if (!res.ok) {
                    toast(res.message, "error");
                    loadFeedback(false);
                    return;
                }
                var deleted = res.data && Number(res.data.deleted) >= 0 ? Number(res.data.deleted) : 0;
                feedbackItems = (feedbackItems || []).filter(function (it) {
                    return it.status !== "tamamlandi";
                });
                toast(deleted + " öneri silindi.", "success");
                drawFeedback();
                loadFeedback(false);
            });
        });
    }

    // Yeni bir yanıt mekanizması yoktur: Bildirim Merkezi o kullanıcı seçili olarak hazırlanır, admin yazıp gönderir.
    function replyToFeedback(item) {
        if (!notifyApi) {
            return;
        }
        closeFeedbackDialog();
        notifyApi.setTarget({
            user_id: item.user_id,
            name: feedbackWho(item),
            username: feedbackUsername(item),
        });
    }

    function buildFeedbackCard() {
        var card = el("section", "card admin-feedback-card");
        var head = el("header", "card-header admin-card-header");
        head.appendChild(el("h2", "card-header-title", "Öneriler"));
        var tools = el("div", "admin-toolbar");
        feedbackSummaryEl = el("span", "admin-summary", "");
        feedbackSummaryEl.setAttribute("role", "status");
        feedbackSummaryEl.setAttribute("aria-live", "polite");
        feedbackClearBtn = el("button", "button button--secondary");
        feedbackClearBtn.type = "button";
        var clearIcon = svgIcon("button-icon", "hi-delete-02");
        clearIcon.setAttribute("aria-hidden", "true");
        feedbackClearBtn.appendChild(clearIcon);
        feedbackClearBtn.appendChild(el("span", "button-label", "Tamamlananları sil"));
        feedbackClearBtn.addEventListener("click", function () {
            clearCompletedFeedback();
        });
        feedbackRefreshBtn = el("button", "button button--secondary");
        feedbackRefreshBtn.type = "button";
        var icon = svgIcon("button-icon", "hi-refresh");
        icon.setAttribute("aria-hidden", "true");
        feedbackRefreshBtn.appendChild(icon);
        feedbackRefreshBtn.appendChild(el("span", "button-label", "Yenile"));
        feedbackRefreshBtn.addEventListener("click", function () {
            loadFeedback(true);
        });
        tools.appendChild(feedbackSummaryEl);
        tools.appendChild(feedbackClearBtn);
        tools.appendChild(feedbackRefreshBtn);
        head.appendChild(tools);
        card.appendChild(head);

        var body = el("div", "card-body");
        var filters = el("div", "admin-filters");
        feedbackKindSeg = buildFeedbackSeg(
            "Tür filtresi",
            [["all", "Tüm türler"]].concat(FEEDBACK_KINDS),
            function () {
                return feedbackKindFilter;
            },
            function (v) {
                feedbackKindFilter = v;
                drawFeedback();
            }
        );
        feedbackStatusSeg = buildFeedbackSeg(
            "Durum filtresi",
            [["all", "Tüm durumlar"]].concat(FEEDBACK_STATUSES),
            function () {
                return feedbackStatusFilter;
            },
            function (v) {
                feedbackStatusFilter = v;
                drawFeedback();
            }
        );
        filters.appendChild(feedbackKindSeg.el);
        filters.appendChild(feedbackStatusSeg.el);
        body.appendChild(filters);

        // Kullanıcılar kartıyla aynı düzen: masaüstünde "x yeni / y öneri" filtre satırının sağında (dikeyde ortalı),
        // mobilde kart başlığındaki araç çubuğunda (Yenile'nin yanında/üstünde) durur.
        var feedbackDesktopMq = global.matchMedia("(min-width: 881px)");
        function placeFeedbackSummary() {
            if (feedbackDesktopMq.matches) {
                filters.appendChild(feedbackSummaryEl);
            } else {
                tools.insertBefore(feedbackSummaryEl, tools.firstChild);
            }
        }
        placeFeedbackSummary();
        if (feedbackDesktopMq.addEventListener) {
            feedbackDesktopMq.addEventListener("change", placeFeedbackSummary);
        } else if (feedbackDesktopMq.addListener) {
            feedbackDesktopMq.addListener(placeFeedbackSummary);
        }

        feedbackListEl = el("div", "admin-feedback-wrap");
        body.appendChild(feedbackListEl);
        card.appendChild(body);
        drawFeedback();
        return card;
    }

    /* ---------- Denetim Kaydı (admin işlem günlüğü) ---------- */
    // Veri yalnızca Edge Function'dan gelir (list_audit_log); tablo tarayıcıdan okunmaz, sonuçlar yalnızca bellekte tutulur.
    var AUDIT_ACTIONS = [
        ["create_user", "Kullanıcı oluşturma"],
        ["delete_user", "Kullanıcı silme"],
        ["set_disabled", "Devre dışı bırakma/açma"],
        ["reset_password", "Şifre sıfırlama"],
        ["update_full_name", "Ad-soyad güncelleme"],
        ["get_user_data", "Kayıtları görüntüleme"],
        ["send_notification", "Bildirim gönderme"],
        ["update_feedback", "Öneri durumu değiştirme"],
        ["delete_feedback", "Öneri silme"],
        ["delete_completed_feedback", "Tamamlananları silme"],
    ];
    var AUDIT_OUTCOME_BADGE = { ok: "success", error: "danger" };
    var AUDIT_OUTCOME_LABEL = { ok: "Başarılı", error: "Hata" };
    var auditItems = null; // null: henüz yüklenmedi
    var auditTruncated = false;
    var auditLoading = false;
    var auditFailed = false;
    var auditErrorShown = false;
    var auditActionFilter = "all";
    var auditFromDate = "";
    var auditToDate = "";
    var auditListEl = null;
    var auditSummaryEl = null;
    var auditRefreshBtn = null;
    var auditApplyBtn = null;
    var auditClearBtn = null;
    var auditActionSelect = null;
    var auditFromInput = null;
    var auditToInput = null;
    var auditDlg = null;
    var auditRefs = null;
    var auditOpenId = null;

    function auditActionLabel(value) {
        return labelOf(AUDIT_ACTIONS, value);
    }

    function findAudit(id) {
        if (!auditItems) {
            return null;
        }
        for (var i = 0; i < auditItems.length; i++) {
            if (auditItems[i].id === id) {
                return auditItems[i];
            }
        }
        return null;
    }

    function applyAuditState() {
        if (auditRefreshBtn) {
            auditRefreshBtn.disabled = busy || auditLoading;
        }
        if (auditApplyBtn) {
            auditApplyBtn.disabled = busy || auditLoading;
        }
        if (auditRefs) {
            auditRefs.close.disabled = busy;
        }
    }

    // details alanlarını işlem tipine göre okunur satırlara çevirir (anahtarlar işleme göre değişir; bkz. güvenlik dosyası).
    function auditDetailRows(item) {
        var d = item.details || {};
        var rows = [];
        switch (item.action) {
            case "send_notification":
                rows.push(["Başlık", d.title ? String(d.title) : "—"]);
                rows.push([
                    "Hedef",
                    d.all === true ? "Herkes" : isFinite(Number(d.recipient_count)) ? Number(d.recipient_count) + " kullanıcı" : "—",
                ]);
                break;
            case "set_disabled":
                rows.push(["Yeni durum", d.disabled === true ? "Devre dışı bırakıldı" : "Devre dışı kaldırıldı"]);
                break;
            case "create_user":
            case "reset_password":
                rows.push(["Şifre", d.password_generated === true ? "Otomatik oluşturuldu" : "Admin tarafından girildi"]);
                break;
            case "update_feedback":
                rows.push(["Öneri", d.feedback_id ? String(d.feedback_id) : "—"]);
                rows.push(["Yeni durum", d.status ? labelOf(FEEDBACK_STATUSES, d.status) : "—"]);
                break;
            case "delete_feedback":
                rows.push(["Öneri", d.feedback_id ? String(d.feedback_id) : "—"]);
                break;
            case "delete_completed_feedback":
                rows.push(["Silinen öneri sayısı", isFinite(Number(d.deleted_count)) ? String(Number(d.deleted_count)) : "0"]);
                break;
            default:
                break;
        }
        return rows;
    }

    // Satırda gösterilecek tek satırlık özet (ayrıntı penceresindeki tam listenin kısası).
    function auditDetailSummary(item) {
        var rows = auditDetailRows(item);
        if (!rows.length) {
            return "—";
        }
        return rows
            .map(function (r) {
                return r[0] + ": " + r[1];
            })
            .join(" · ");
    }

    function loadAuditLog(manual) {
        if (auditLoading) {
            return;
        }
        if (auditFromDate && auditToDate && auditFromDate > auditToDate) {
            toast("Başlangıç tarihi bitişten sonra olamaz.", "error");
            return;
        }
        auditLoading = true;
        applyAuditState();
        if (auditItems === null) {
            drawAuditLog();
        }
        var body = { action: "list_audit_log" };
        if (auditActionFilter !== "all") {
            body.audit_action = auditActionFilter;
        }
        if (auditFromDate) {
            body.from_date = auditFromDate;
        }
        if (auditToDate) {
            body.to_date = auditToDate;
        }
        callFunction(body).then(function (res) {
            auditLoading = false;
            applyAuditState();
            if (!res.ok || !res.data || !Array.isArray(res.data.items)) {
                auditFailed = auditItems === null;
                if (active && (manual === true || !auditErrorShown)) {
                    auditErrorShown = true;
                    toast(res.message || GENERIC_ERROR, "error");
                }
                drawAuditLog();
                return;
            }
            auditFailed = false;
            auditErrorShown = false;
            auditItems = res.data.items;
            auditTruncated = res.data.truncated === true;
            drawAuditLog();
            syncAuditDialog();
        });
    }

    function buildAuditRow(item) {
        var row = el("div", "admin-audit-row");
        var open = el("button", "admin-audit-open");
        open.type = "button";
        var top = el("span", "admin-audit-top");
        top.appendChild(el("span", "status-badge status-badge--neutral", auditActionLabel(item.action)));
        top.appendChild(
            el(
                "span",
                "status-badge status-badge--" + (AUDIT_OUTCOME_BADGE[item.outcome] || "neutral"),
                AUDIT_OUTCOME_LABEL[item.outcome] || String(item.outcome || "—")
            )
        );
        top.appendChild(el("span", "admin-audit-date", formatDateTime(item.created_at)));
        open.appendChild(top);
        open.appendChild(el("span", "admin-audit-target", item.target_username ? String(item.target_username) : "—"));
        open.appendChild(el("span", "admin-audit-detail", auditDetailSummary(item)));
        open.addEventListener("click", function () {
            openAuditDialog(item.id);
        });
        row.appendChild(open);
        return row;
    }

    function drawAuditLog() {
        if (!auditListEl) {
            return;
        }
        auditListEl.textContent = "";
        auditSummaryEl.textContent = "";
        applyAuditState();
        if (auditItems === null) {
            auditListEl.appendChild(
                auditFailed ? emptyState("Denetim kaydı yüklenemedi", "Yenile düğmesiyle tekrar dene.") : emptyState("Yükleniyor…")
            );
            return;
        }
        auditSummaryEl.textContent = auditItems.length + " kayıt";
        if (!auditItems.length) {
            auditListEl.appendChild(emptyState("Kayıt yok", "Seçili filtrelerle eşleşen bir denetim kaydı yok."));
        } else {
            var wrap = el("div", "admin-audit-list");
            auditItems.forEach(function (item) {
                wrap.appendChild(buildAuditRow(item));
            });
            auditListEl.appendChild(wrap);
        }
        if (auditTruncated) {
            auditListEl.appendChild(el("p", "admin-audit-note", "En yeni " + auditItems.length + " kayıt gösteriliyor."));
        }
    }

    /* --- Ayrıntı penceresi (salt okunur) --- */
    function buildAuditDialog() {
        auditDlg = el("dialog", "admin-dialog admin-audit-dialog");
        auditDlg.setAttribute("aria-labelledby", "admin-audit-title");
        var box = el("div", "admin-dialog-form");
        var title = el("h2", "admin-audit-title");
        title.id = "admin-audit-title";
        var meta = el("p", "admin-audit-meta");
        var rowsEl = el("div", "admin-audit-rows");

        var actions = el("div", "admin-dialog-actions");
        var close = el("button", "button button--secondary");
        close.type = "button";
        close.appendChild(el("span", "button-label", "Kapat"));
        close.addEventListener("click", closeAuditDialog);
        actions.appendChild(close);

        box.appendChild(title);
        box.appendChild(meta);
        box.appendChild(rowsEl);
        box.appendChild(actions);
        auditDlg.appendChild(box);
        auditDlg.addEventListener("close", function () {
            auditOpenId = null;
        });
        document.body.appendChild(auditDlg);
        auditRefs = { title: title, meta: meta, rows: rowsEl, close: close };
    }

    function auditKvRow(label, value) {
        var row = el("div", "admin-audit-kv");
        row.appendChild(el("span", "admin-audit-kv-label", label));
        row.appendChild(el("span", "admin-audit-kv-value", value));
        return row;
    }

    function syncAuditDialog() {
        if (!auditDlg || !auditDlg.open) {
            return;
        }
        var item = findAudit(auditOpenId);
        if (!item) {
            closeAuditDialog();
            return;
        }
        auditRefs.title.textContent = auditActionLabel(item.action);
        auditRefs.meta.textContent = formatDateTime(item.created_at);
        auditRefs.rows.textContent = "";
        auditRefs.rows.appendChild(auditKvRow("Sonuç", AUDIT_OUTCOME_LABEL[item.outcome] || String(item.outcome || "—")));
        if (item.status_code !== undefined && item.status_code !== null) {
            auditRefs.rows.appendChild(auditKvRow("Durum kodu", String(item.status_code)));
        }
        auditRefs.rows.appendChild(auditKvRow("Hedef kullanıcı", item.target_username ? String(item.target_username) : "—"));
        auditDetailRows(item).forEach(function (r) {
            auditRefs.rows.appendChild(auditKvRow(r[0], r[1]));
        });
        auditRefs.rows.appendChild(auditKvRow("IP", item.ip ? String(item.ip) : "—"));
        auditRefs.rows.appendChild(auditKvRow("Tarayıcı", item.user_agent ? String(item.user_agent) : "—"));
        applyAuditState();
    }

    function openAuditDialog(id) {
        if (!findAudit(id)) {
            return;
        }
        if (!auditDlg) {
            buildAuditDialog();
        }
        auditOpenId = id;
        if (!auditDlg.open) {
            auditDlg.showModal();
        }
        syncAuditDialog();
    }

    function closeAuditDialog() {
        if (auditDlg && auditDlg.open) {
            auditDlg.close();
        }
        auditOpenId = null;
    }

    function resetAuditFilters() {
        auditActionFilter = "all";
        auditFromDate = "";
        auditToDate = "";
        if (auditActionSelect) {
            auditActionSelect.value = "all";
        }
        if (auditFromInput) {
            auditFromInput.value = "";
        }
        if (auditToInput) {
            auditToInput.value = "";
        }
    }

    function buildAuditCard() {
        var card = el("section", "card admin-audit-card");
        var head = el("header", "card-header admin-card-header");
        head.appendChild(el("h2", "card-header-title", "Denetim Kaydı"));
        var tools = el("div", "admin-toolbar");
        auditSummaryEl = el("span", "admin-summary", "");
        auditSummaryEl.setAttribute("role", "status");
        auditSummaryEl.setAttribute("aria-live", "polite");
        auditClearBtn = el("button", "button button--secondary");
        auditClearBtn.type = "button";
        var clearIcon = svgIcon("button-icon", "hi-remove-01");
        clearIcon.setAttribute("aria-hidden", "true");
        auditClearBtn.appendChild(clearIcon);
        auditClearBtn.appendChild(el("span", "button-label", "Filtreleri temizle"));
        auditClearBtn.addEventListener("click", function () {
            resetAuditFilters();
            loadAuditLog(true);
        });
        auditRefreshBtn = el("button", "button button--secondary");
        auditRefreshBtn.type = "button";
        var icon = svgIcon("button-icon", "hi-refresh");
        icon.setAttribute("aria-hidden", "true");
        auditRefreshBtn.appendChild(icon);
        auditRefreshBtn.appendChild(el("span", "button-label", "Yenile"));
        auditRefreshBtn.addEventListener("click", function () {
            loadAuditLog(true);
        });
        tools.appendChild(auditSummaryEl);
        tools.appendChild(auditClearBtn);
        tools.appendChild(auditRefreshBtn);
        head.appendChild(tools);
        card.appendChild(head);

        var body = el("div", "card-body");
        var filters = el("div", "admin-filters");

        var actionField = el("label", "field admin-audit-field");
        actionField.appendChild(el("span", "field-label", "İşlem"));
        auditActionSelect = el("select", "field-input");
        var allOpt = el("option", null, "Tüm işlemler");
        allOpt.value = "all";
        auditActionSelect.appendChild(allOpt);
        AUDIT_ACTIONS.forEach(function (o) {
            var opt = el("option", null, o[1]);
            opt.value = o[0];
            auditActionSelect.appendChild(opt);
        });
        auditActionSelect.value = "all";
        actionField.appendChild(auditActionSelect);
        filters.appendChild(actionField);

        var fromField = el("label", "field admin-audit-field");
        fromField.appendChild(el("span", "field-label", "Başlangıç"));
        auditFromInput = el("input", "field-input date-picker-input");
        auditFromInput.type = "date";
        fromField.appendChild(auditFromInput);
        filters.appendChild(fromField);

        var toField = el("label", "field admin-audit-field");
        toField.appendChild(el("span", "field-label", "Bitiş"));
        auditToInput = el("input", "field-input date-picker-input");
        auditToInput.type = "date";
        toField.appendChild(auditToInput);
        filters.appendChild(toField);

        auditApplyBtn = el("button", "button button--primary admin-audit-apply");
        auditApplyBtn.type = "button";
        auditApplyBtn.appendChild(el("span", "button-label", "Uygula"));
        auditApplyBtn.addEventListener("click", function () {
            auditActionFilter = auditActionSelect.value;
            auditFromDate = auditFromInput.value;
            auditToDate = auditToInput.value;
            loadAuditLog(true);
        });
        filters.appendChild(auditApplyBtn);
        body.appendChild(filters);

        // Uygulamanın özel takvimi (app.js); yüklenemezse yerel tarih alanı çalışmaya devam eder.
        var controlsApi = global.DiyetistanControls;
        if (controlsApi && typeof controlsApi.enhanceDate === "function") {
            controlsApi.enhanceDate(auditFromInput);
            controlsApi.enhanceDate(auditToInput);
        }

        auditListEl = el("div", "admin-feedback-wrap");
        body.appendChild(auditListEl);
        card.appendChild(body);
        drawAuditLog();
        return card;
    }

    /* ---------- Devre dışı bırakma ve silme ---------- */
    // Edge Function'dan kullanıcıların devre dışı durumunu alır (profile_status'ta yok). Başarısızsa
    // states null kalır, "Devre dışı bırak" düğmesi pasif olur ve sonraki yenilemede yeniden denenir.
    function fetchStates() {
        if (statesLoading) {
            return;
        }
        statesLoading = true;
        callFunction({ action: "list_users" }).then(function (res) {
            statesLoading = false;
            if (!active || !res.ok || !res.data || !Array.isArray(res.data.users)) {
                return;
            }
            var map = {};
            res.data.users.forEach(function (u) {
                if (u && u.user_id) {
                    map[u.user_id] = u.disabled === true;
                }
            });
            states = map;
            draw();
        });
    }

    function isDisabledUser(r) {
        return !!states && states[r.user_id] === true;
    }

    function whoText(r) {
        var name = displayName(r);
        return r.username && String(r.username) !== name ? name + " (" + r.username + ")" : name;
    }

    function toggleDisabled(r) {
        if (busy || !r.user_id || states === null) {
            return;
        }
        var disable = !isDisabledUser(r);
        var who = whoText(r);
        openDialog({
            title: disable ? "Hesabı devre dışı bırak" : "Hesabı etkinleştir",
            message: disable
                ? who +
                  " devre dışı bırakılacak: yeniden giriş yapamaz, verileri silinmez. İstediğin zaman yeniden etkinleştirebilirsin. " +
                  "Açık oturumu, güvenlik süresi (yaklaşık 1 saat) dolana kadar çalışabilir."
                : who + " yeniden etkinleştirilecek ve tekrar giriş yapabilecek.",
            confirmLabel: disable ? "Devre dışı bırak" : "Etkinleştir",
            cancelLabel: "Vazgeç",
        }).then(function (ok) {
            if (!ok) {
                return;
            }
            setBusy(true);
            callFunction({ action: "set_disabled", user_id: r.user_id, disabled: disable }).then(function (res) {
                setBusy(false);
                if (!res.ok) {
                    toast(res.message, "error");
                    return;
                }
                toast(disable ? "Hesap devre dışı bırakıldı." : "Hesap etkinleştirildi.", "success");
                closeSheet();
                load(true);
            });
        });
    }

    function buildDeleteDialog() {
        deleteDlg = el("dialog", "admin-dialog admin-delete-dialog");
        var form = el("form", "admin-dialog-form");
        form.method = "dialog";
        form.setAttribute("novalidate", "");
        form.appendChild(el("h2", "admin-dialog-title", "Kullanıcıyı sil"));
        form.appendChild(el("p", "admin-dialog-message admin-delete-message"));

        var f = el("label", "field");
        f.appendChild(el("span", "field-label admin-delete-label"));
        var input = el("input", "field-input admin-delete-input");
        input.type = "text";
        input.setAttribute("autocomplete", "off");
        input.setAttribute("autocapitalize", "off");
        input.setAttribute("spellcheck", "false");
        f.appendChild(input);
        form.appendChild(f);

        form.appendChild(el("p", "admin-dialog-error"));

        var actions = el("div", "admin-dialog-actions");
        var cancel = el("button", "button button--secondary admin-dialog-cancel");
        cancel.type = "submit";
        cancel.value = "cancel";
        cancel.appendChild(el("span", "button-label", "Vazgeç"));
        var ok = el("button", "button button--danger admin-dialog-ok");
        ok.type = "submit";
        ok.value = "confirm";
        ok.appendChild(el("span", "button-label", "Kalıcı olarak sil"));
        actions.appendChild(cancel);
        actions.appendChild(ok);
        form.appendChild(actions);

        input.addEventListener("keydown", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                ok.click();
            }
        });

        // Yazılan kullanıcı adı hesabınkiyle eşleşmezse pencere kapanmaz.
        form.addEventListener("submit", function (e) {
            var submitter = e.submitter;
            if (!submitter || submitter.value !== "confirm") {
                return;
            }
            var expected = deleteDlg.getAttribute("data-expected") || "";
            if (!expected || normalizeUsername(input.value) !== expected) {
                e.preventDefault();
                var err = deleteDlg.querySelector(".admin-dialog-error");
                err.textContent = "Yazdığın kullanıcı adı eşleşmiyor.";
                err.hidden = false;
            }
        });

        deleteDlg.appendChild(form);
        document.body.appendChild(deleteDlg);
    }

    // Vazgeçilirse null; onaylanırsa yazılan (normalize edilmiş) kullanıcı adı döner.
    function openDeleteDialog(who, username) {
        return new Promise(function (resolve) {
            if (!deleteDlg) {
                buildDeleteDialog();
            }
            var input = deleteDlg.querySelector(".admin-delete-input");
            var errBox = deleteDlg.querySelector(".admin-dialog-error");
            deleteDlg.setAttribute("data-expected", normalizeUsername(username) || "");
            deleteDlg.querySelector(".admin-delete-message").textContent =
                who +
                " ve tüm verileri (kilo, öğün kayıtları, ayarlar) kalıcı olarak silinecek. Bu işlem geri alınamaz. " +
                "Geçici olarak engellemek istiyorsan bunun yerine \"Devre dışı bırak\"ı kullan.";
            deleteDlg.querySelector(".admin-delete-label").textContent = "Onay için kullanıcı adını yaz: " + username;
            input.value = "";
            errBox.textContent = "";
            errBox.hidden = true;
            deleteDlg.returnValue = "";
            var onClose = function () {
                deleteDlg.removeEventListener("close", onClose);
                var result = deleteDlg.returnValue === "confirm" ? normalizeUsername(input.value) : null;
                input.value = "";
                resolve(result);
            };
            deleteDlg.addEventListener("close", onClose);
            deleteDlg.showModal();
            input.focus();
        });
    }

    function deleteUser(r) {
        if (busy || !r.user_id || !r.username) {
            return;
        }
        openDeleteDialog(whoText(r), String(r.username)).then(function (typed) {
            if (!typed) {
                return;
            }
            setBusy(true);
            callFunction({ action: "delete_user", user_id: r.user_id, confirm_username: typed }).then(function (res) {
                setBusy(false);
                if (!res.ok) {
                    toast(res.message, "error");
                    return;
                }
                toast("Kullanıcı silindi.", "success");
                closeSheet();
                load(true);
            });
        });
    }

    /* ---------- Kullanıcı işlemleri penceresi (satıra tıklayınca) ---------- */
    // Masaüstünde ortada modal, mobilde (≤880px) alttan kayan panel: aynı <dialog>, farklı CSS.
    // İşlemler eski pencereleri (şifre, ad-soyad, onay, silme) bu pencerenin ÜSTÜNDE açar;
    // başarılı olunca bu pencere kapanır, vazgeçilirse geri dönülür.
    function buildSheetItem(iconClass, label, extraClass, onClick) {
        var b = el("button", "admin-sheet-item admin-action" + (extraClass ? " " + extraClass : ""));
        b.type = "button";
        var icon = svgIcon("admin-sheet-item-icon", iconClass);
        icon.setAttribute("aria-hidden", "true");
        b.appendChild(icon);
        var text = el("span", "admin-sheet-item-label", label);
        b.appendChild(text);
        b.addEventListener("click", function () {
            if (sheetRow) {
                onClick(sheetRow);
            }
        });
        return { button: b, icon: icon, label: text };
    }

    /* ---------- Kayıtları gör (salt okunur) ---------- */
    // Veri yalnızca pencere açıkken bellekte tutulur; tarayıcı depolamasına yazılmaz.
    var recordsDlg = null;
    var recordsRefs = null;
    var recordsRow = null;
    var recordsRequest = 0; // eski isteğin yanıtı yeni pencereye yazılmasın

    function buildRecords() {
        recordsDlg = el("dialog", "admin-dialog admin-records");
        recordsDlg.setAttribute("aria-labelledby", "admin-records-title");
        recordsDlg.setAttribute("autofocus", "");
        recordsDlg.tabIndex = -1;
        var box = el("div", "admin-records-box");

        var head = el("div", "admin-records-head");
        var back = el("button", "button button--secondary button--small button--icon admin-records-back");
        back.type = "button";
        back.setAttribute("aria-label", "Kullanıcı detayına dön");
        var backIcon = svgIcon("button-icon", "hi-arrow-left-01");
        backIcon.setAttribute("aria-hidden", "true");
        back.appendChild(backIcon);
        back.addEventListener("click", backFromRecords);
        head.appendChild(back);
        var headText = el("div", "admin-records-head-text");
        var title = el("h2", "admin-records-title");
        title.id = "admin-records-title";
        var sub = el("p", "admin-records-sub");
        headText.appendChild(title);
        headText.appendChild(sub);
        head.appendChild(headText);
        head.appendChild(el("span", "status-badge status-badge--neutral", "Salt okunur"));
        box.appendChild(head);

        var body = el("div", "admin-records-body");
        body.setAttribute("aria-live", "polite");
        var msg = el("div", "admin-records-msg");
        var content = el("div", "admin-records-content");
        content.hidden = true;

        // Aralık araç çubuğu pencere ömrü boyunca bir kez kurulur; yalnızca altındaki sonuçlar yenilenir.
        var toolbar = el("div", "admin-records-toolbar");
        var seg = el("div", "segmented admin-records-segmented");
        seg.setAttribute("data-segmented", "admin-records-range");
        seg.setAttribute("role", "group");
        seg.setAttribute("aria-label", "Gün aralığı");
        RECORD_RANGES.forEach(function (o) {
            var b = el("button", "segmented-button", o[1]);
            b.type = "button";
            b.setAttribute("data-value", String(o[0]));
            seg.appendChild(b);
        });
        // app.js belge düzeyinde .segmented-button tıklamalarını dinler; bu tıklamalar ona ulaşmasın.
        seg.addEventListener("click", function (e) {
            e.stopPropagation();
            var b = e.target.closest(".segmented-button");
            if (!b || !recordsData) {
                return;
            }
            var end = global.DiyetistanUtil.today();
            setRecordsRange(global.DiyetistanUtil.addDays(end, -(Number(b.getAttribute("data-value")) - 1)), end);
        });
        toolbar.appendChild(seg);

        var range = el("div", "admin-records-range");
        var startInput = el("input", "date-picker-input");
        startInput.type = "date";
        startInput.setAttribute("aria-label", "Başlangıç tarihi");
        var endInput = el("input", "date-picker-input");
        endInput.type = "date";
        endInput.setAttribute("aria-label", "Bitiş tarihi");
        range.appendChild(startInput);
        range.appendChild(el("span", "admin-records-range-sep", "–"));
        range.appendChild(endInput);
        toolbar.appendChild(range);
        content.appendChild(toolbar);

        var results = el("div", "admin-records-results");
        content.appendChild(results);
        body.appendChild(msg);
        body.appendChild(content);
        box.appendChild(body);
        recordsDlg.appendChild(box);
        document.body.appendChild(recordsDlg);

        // Seçilen tarihler geçerliyse aralık olur. Başlangıç bitişten sonra, bitiş bugünden sonra seçilemez (takvimde pasif).
        function onDateChange() {
            var u = global.DiyetistanUtil;
            if (u.isDateString(startInput.value) && u.isDateString(endInput.value) && startInput.value <= endInput.value) {
                setRecordsRange(startInput.value, endInput.value);
            } else {
                syncRecordsToolbar();
            }
        }
        startInput.addEventListener("change", onDateChange);
        endInput.addEventListener("change", onDateChange);
        // Uygulamanın özel takvimi (app.js); yüklenemezse yerel tarih alanı çalışmaya devam eder.
        var controlsApi = global.DiyetistanControls;
        if (controlsApi && typeof controlsApi.enhanceDate === "function") {
            controlsApi.enhanceDate(startInput);
            controlsApi.enhanceDate(endInput);
        }

        // Takvim açıkken Esc yalnızca takvimi kapatır, pencereyi değil.
        var escWasCalendar = false;
        recordsDlg.addEventListener("keydown", function (e) {
            if (e.key === "Escape") {
                escWasCalendar = !!recordsDlg.querySelector(".custom-date-popover:not([hidden])");
            }
        });

        // Esc ve arka plana tıklamak da geri okuyla aynı: kullanıcı detayına döner.
        recordsDlg.addEventListener("cancel", function (e) {
            e.preventDefault();
            if (escWasCalendar) {
                escWasCalendar = false;
                return;
            }
            backFromRecords();
        });
        recordsDlg.addEventListener("click", function (e) {
            if (e.target === recordsDlg) {
                backFromRecords();
            }
        });
        recordsRefs = { title: title, sub: sub, body: body, msg: msg, content: content, results: results, seg: seg, start: startInput, end: endInput };
    }

    function recordsMessage(text, retry) {
        recordsRefs.content.hidden = true;
        recordsRefs.msg.hidden = false;
        recordsRefs.msg.textContent = "";
        recordsRefs.msg.appendChild(el("p", "admin-records-message", text));
        if (retry) {
            var again = el("button", "button button--secondary");
            again.type = "button";
            again.appendChild(el("span", "button-label", "Tekrar dene"));
            again.addEventListener("click", loadRecords);
            recordsRefs.msg.appendChild(again);
        }
    }

    var recordsData = null; // yalnızca pencere açıkken bellekte
    var recordsUpdatedAt = null;
    var recordsStart = ""; // seçili aralık (YYYY-AA-GG), bitiş dahil
    var recordsEnd = "";
    var RECORD_RANGES = [
        [7, "7 gün"],
        [30, "30 gün"],
        [90, "90 gün"],
    ];

    function isNum(v) {
        return typeof v === "number" && isFinite(v);
    }

    // Kullanıcının kendi uygulamasındaki hesapla aynı mantık (Raporlar): öğün yemeklerinin kcal toplamı + kahve/süt kalorisi.
    // Veri sunucudan ham geldiği için her alan tek tek doğrulanır.
    function rawMeals(day) {
        var out = [];
        [day.meals, day.snacks].forEach(function (list) {
            if (Array.isArray(list)) {
                list.forEach(function (m) {
                    if (m && typeof m === "object") {
                        out.push(m);
                    }
                });
            }
        });
        return out;
    }

    function rawFoods(m) {
        return Array.isArray(m.foods)
            ? m.foods.filter(function (f) {
                  return f && typeof f === "object";
              })
            : [];
    }

    function dayKcal(day) {
        var total = 0;
        var has = false;
        rawMeals(day).forEach(function (m) {
            rawFoods(m).forEach(function (f) {
                if (isNum(f.calories)) {
                    total += f.calories;
                    has = true;
                }
            });
        });
        var coffee = isNum(day.coffeeSpoons) ? day.coffeeSpoons : 0;
        var milk = isNum(day.milkMl) ? day.milkMl : 0;
        var calc = global.DiyetistanCalc;
        if (calc && (coffee > 0 || milk > 0)) {
            var drinks = calc.drinkCalories({ coffeeSpoons: coffee, milkMl: milk }).total;
            if (drinks > 0) {
                total += drinks;
                has = true;
            }
        }
        return has ? total : null;
    }

    function dayHasEntry(day) {
        if (isNum(day.waterMl) && day.waterMl > 0) {
            return true;
        }
        if ((isNum(day.coffeeSpoons) && day.coffeeSpoons > 0) || (isNum(day.milkMl) && day.milkMl > 0)) {
            return true;
        }
        if (isNum(day.sweet) || isNum(day.hunger)) {
            return true;
        }
        return rawMeals(day).some(function (m) {
            return rawFoods(m).some(function (f) {
                return (typeof f.name === "string" && f.name.trim() !== "") || isNum(f.calories);
            });
        });
    }

    function average(list) {
        if (!list.length) {
            return null;
        }
        var sum = 0;
        list.forEach(function (v) {
            sum += v;
        });
        return sum / list.length;
    }

    function recordsStats(data, start, end) {
        var weights = (Array.isArray(data.weights) ? data.weights : [])
            .filter(function (w) {
                return w && typeof w.date === "string" && isNum(w.weight) && w.date >= start && w.date <= end;
            })
            .sort(function (a, b) {
                return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
            });
        var kcal = [];
        var water = [];
        var logged = 0;
        var allDays = data.days && typeof data.days === "object" ? data.days : {};
        Object.keys(allDays).forEach(function (k) {
            var day = allDays[k];
            if (k < start || k > end || !day || typeof day !== "object") {
                return;
            }
            if (dayHasEntry(day)) {
                logged++;
            }
            var c = dayKcal(day);
            if (c !== null) {
                kcal.push(c);
            }
            if (isNum(day.waterMl) && day.waterMl > 0) {
                water.push(day.waterMl);
            }
        });
        return {
            weights: weights,
            avgKcal: average(kcal),
            kcalDays: kcal.length,
            avgWater: average(water),
            waterDays: water.length,
            logged: logged,
        };
    }

    var DAY_PREVIEW = 7; // ilk açılışta gösterilen gün sayısı
    var recordsShowAll = false;

    function mealKcal(m) {
        var total = 0;
        var has = false;
        rawFoods(m).forEach(function (f) {
            if (isNum(f.calories)) {
                total += f.calories;
                has = true;
            }
        });
        return has ? total : null;
    }

    // Yemek adı; veritabanından seçilmiş ve birimi olan yemeklerde miktar da yazılır: "Beyaz peynir (150 g)".
    function foodText(f) {
        var name = typeof f.name === "string" ? f.name.trim() : "";
        if (name && typeof f.product === "string" && isNum(f.amount) && f.amount > 0 && typeof f.unit === "string" && f.unit.trim()) {
            return name + " (" + String(f.amount).replace(".", ",") + " " + f.unit.trim() + ")";
        }
        return name;
    }

    function mealHasEntry(m) {
        return rawFoods(m).some(function (f) {
            return foodText(f) !== "" || isNum(f.calories);
        });
    }

    function dayDateLabel(k) {
        return global.DiyetistanUtil.parseDate(k).toLocaleDateString("tr-TR", { weekday: "short", day: "numeric", month: "short" });
    }

    function dayLine(label, value) {
        var row = el("div", "admin-records-line");
        row.appendChild(el("span", "admin-records-line-label", label));
        row.appendChild(el("span", "admin-records-line-value", value));
        return row;
    }

    function buildDayDetail(day) {
        var util = global.DiyetistanUtil;
        var calc = global.DiyetistanCalc;
        var box = el("div", "admin-records-day-detail");
        var groups = [];
        (Array.isArray(day.meals) ? day.meals : []).forEach(function (m, i) {
            if (m && typeof m === "object") {
                groups.push({ name: calc.mealName(i), meal: m });
            }
        });
        (Array.isArray(day.snacks) ? day.snacks : []).forEach(function (m, i) {
            if (m && typeof m === "object") {
                groups.push({ name: calc.snackName(i), meal: m });
            }
        });
        var any = false;
        groups.forEach(function (g) {
            if (!mealHasEntry(g.meal)) {
                return;
            }
            any = true;
            var meal = el("div", "admin-records-meal");
            var kcal = mealKcal(g.meal);
            var head = el("div", "admin-records-meal-head");
            head.appendChild(el("span", "admin-records-meal-name", g.name));
            head.appendChild(el("span", "admin-records-meal-kcal", kcal === null ? "—" : util.formatNumber(kcal, 0) + " kcal"));
            meal.appendChild(head);
            rawFoods(g.meal).forEach(function (f) {
                var text = foodText(f);
                if (!text && !isNum(f.calories)) {
                    return;
                }
                var line = el("div", "admin-records-food");
                line.appendChild(el("span", "admin-records-food-name", text || "Adsız yemek"));
                line.appendChild(el("span", "admin-records-food-kcal", isNum(f.calories) ? util.formatNumber(f.calories, 0) + " kcal" : "—"));
                meal.appendChild(line);
            });
            box.appendChild(meal);
        });
        if (!any) {
            box.appendChild(el("p", "admin-records-day-empty", "Bu günde öğün kaydı yok."));
        }

        var extras = el("div", "admin-records-extras");
        if (isNum(day.waterMl) && day.waterMl > 0) {
            extras.appendChild(dayLine("Su", util.formatNumber(day.waterMl / 1000, 2) + " L"));
        }
        if (isNum(day.coffeeSpoons) && day.coffeeSpoons > 0) {
            extras.appendChild(dayLine("Kahve", util.formatNumber(day.coffeeSpoons, 1) + " kaşık"));
        }
        if (isNum(day.milkMl) && day.milkMl > 0) {
            extras.appendChild(dayLine("Süt", util.formatNumber(day.milkMl, 0) + " ml"));
        }
        if (isNum(day.sweet)) {
            extras.appendChild(dayLine("Tatlı isteği", util.formatNumber(day.sweet, 0) + " / 10"));
        }
        if (isNum(day.hunger)) {
            extras.appendChild(dayLine("Açlık hissi", util.formatNumber(day.hunger, 0) + " / 10"));
        }
        if (extras.childNodes.length) {
            box.appendChild(extras);
        }
        return box;
    }

    function buildDayRow(k, day) {
        var util = global.DiyetistanUtil;
        var calc = global.DiyetistanCalc;
        var item = el("details", "admin-records-day");
        var sum = el("summary", "admin-records-day-summary");
        sum.appendChild(el("span", "admin-records-day-date", dayDateLabel(k)));
        var kcal = dayKcal(day);
        var parts = [kcal === null ? "— kcal" : util.formatNumber(kcal, 0) + " kcal"];
        if (isNum(day.waterMl) && day.waterMl > 0) {
            parts.push(util.formatNumber(day.waterMl / 1000, 2) + " L");
        }
        var meals = rawMeals(day).filter(mealHasEntry).length;
        if (meals > 0) {
            parts.push(meals + " öğün");
        }
        sum.appendChild(el("span", "admin-records-day-meta", parts.join(" · ")));
        item.appendChild(sum);
        // Öğünler yalnızca gün açılınca oluşturulur.
        var built = false;
        item.addEventListener("toggle", function () {
            if (item.open && !built) {
                built = true;
                item.appendChild(buildDayDetail(day));
            }
        });
        return item;
    }

    function buildDayList(data, start, end) {
        var util = global.DiyetistanUtil;
        var all = data.days && typeof data.days === "object" ? data.days : {};
        var keys = Object.keys(all)
            .filter(function (k) {
                var d = all[k];
                return util.isDateString(k) && k >= start && k <= end && d && typeof d === "object" && dayHasEntry(d);
            })
            .sort()
            .reverse();
        var box = el("div", "admin-records-days");
        box.appendChild(el("h3", "admin-records-days-title", "Günlük kayıtlar"));
        if (!keys.length) {
            box.appendChild(el("p", "admin-records-message", "Bu aralıkta günlük kayıt yok."));
            return box;
        }
        var list = el("div", "admin-records-day-list");
        box.appendChild(list);
        function fill() {
            list.textContent = "";
            keys.slice(0, recordsShowAll ? keys.length : DAY_PREVIEW).forEach(function (k) {
                list.appendChild(buildDayRow(k, all[k]));
            });
        }
        fill();
        if (keys.length > DAY_PREVIEW) {
            var more = el("button", "button button--secondary");
            more.type = "button";
            more.appendChild(el("span", "button-label", "Daha fazla göster (" + (keys.length - DAY_PREVIEW) + " gün)"));
            more.addEventListener("click", function () {
                recordsShowAll = true;
                fill();
                more.remove();
            });
            box.appendChild(more);
        }
        return box;
    }

    function recordCard(icon, title, value, note) {
        var card = el("div", "summary-card");
        var head = el("div", "summary-card-header");
        var i = svgIcon("summary-card-header-icon", icon);
        i.setAttribute("aria-hidden", "true");
        head.appendChild(i);
        head.appendChild(el("span", "summary-card-header-title", title));
        card.appendChild(head);
        card.appendChild(el("div", "summary-card-value", value));
        card.appendChild(el("p", "summary-card-note summary-card-note--muted", note));
        return card;
    }

    function rangeDayCount(start, end) {
        var u = global.DiyetistanUtil;
        return Math.round((u.parseDate(end) - u.parseDate(start)) / 86400000) + 1;
    }

    // Araç çubuğunu seçili aralıkla eşitler: tarih alanları, takvim sınırları ve hazır aralık vurgusu.
    function syncRecordsToolbar() {
        var u = global.DiyetistanUtil;
        var today = u.today();
        var refs = recordsRefs;
        refs.start.max = recordsEnd;
        refs.end.min = recordsStart;
        refs.end.max = today;
        if (refs.start.value !== recordsStart) {
            refs.start.value = recordsStart;
        }
        if (refs.end.value !== recordsEnd) {
            refs.end.value = recordsEnd;
        }
        Array.prototype.forEach.call(refs.seg.querySelectorAll(".segmented-button"), function (b) {
            var n = Number(b.getAttribute("data-value"));
            var on = recordsEnd === today && recordsStart === u.addDays(today, -(n - 1));
            b.classList.toggle("segmented-button--active", on);
            b.setAttribute("aria-pressed", on ? "true" : "false");
        });
    }

    function setRecordsRange(start, end) {
        recordsStart = start;
        recordsEnd = end;
        recordsShowAll = false;
        syncRecordsToolbar();
        renderRecordsResults();
    }

    function renderRecordsResults() {
        var util = global.DiyetistanUtil;
        var st = recordsStats(recordsData, recordsStart, recordsEnd);
        var total = rangeDayCount(recordsStart, recordsEnd);
        var wrap = recordsRefs.results;
        wrap.textContent = "";

        var cards = el("div", "admin-records-cards");

        var weightValue = "—";
        var weightNote = "Bu aralıkta kilo kaydı yok.";
        if (st.weights.length) {
            var first = st.weights[0];
            var last = st.weights[st.weights.length - 1];
            weightValue = util.formatNumber(last.weight, 1) + " kg";
            weightNote =
                st.weights.length === 1
                    ? "Aralıkta tek kayıt"
                    : "Değişim " + util.formatSigned(last.weight - first.weight, 1, "kg") + " (" + st.weights.length + " kayıt)";
        }
        cards.appendChild(recordCard("hi-weight-scale", "Son kilo", weightValue, weightNote));

        cards.appendChild(
            recordCard(
                "hi-fire-02",
                "Ortalama kalori",
                st.avgKcal === null ? "—" : util.formatNumber(st.avgKcal, 0) + " kcal",
                st.avgKcal === null ? "Bu aralıkta kalori kaydı yok." : st.kcalDays + " günün ortalaması"
            )
        );

        cards.appendChild(
            recordCard(
                "hi-droplet",
                "Ortalama su",
                st.avgWater === null ? "—" : util.formatNumber(st.avgWater / 1000, 2) + " L",
                st.avgWater === null ? "Bu aralıkta su kaydı yok." : st.waterDays + " günün ortalaması"
            )
        );

        cards.appendChild(
            recordCard("hi-calendar-check-01", "Kayıtlı gün", st.logged + " / " + total, "Seçili aralıkta kayıt girilen gün")
        );
        wrap.appendChild(cards);
        wrap.appendChild(buildDayList(recordsData, recordsStart, recordsEnd));
        wrap.appendChild(el("p", "admin-records-updated", "Buluta son kayıt: " + formatDateTime(recordsUpdatedAt)));
    }

    function renderRecords() {
        recordsRefs.msg.hidden = true;
        recordsRefs.msg.textContent = "";
        recordsRefs.content.hidden = false;
        syncRecordsToolbar();
        renderRecordsResults();
    }

    function loadRecords() {
        var request = ++recordsRequest;
        recordsMessage("Kayıtlar yükleniyor…");
        callFunction({ action: "get_user_data", user_id: recordsRow.user_id }).then(function (res) {
            if (request !== recordsRequest) {
                return;
            }
            if (!res.ok) {
                recordsMessage(res.message, true);
                return;
            }
            var data = res.data.data;
            var weights = data && Array.isArray(data.weights) ? data.weights.length : 0;
            var days = data && data.days ? Object.keys(data.days).length : 0;
            if (!weights && !days) {
                recordsMessage("Bu kullanıcının henüz kaydı yok.");
                return;
            }
            recordsData = data;
            recordsUpdatedAt = res.data.updated_at;
            renderRecords();
        });
    }

    function openRecords(r) {
        if (!recordsDlg) {
            buildRecords();
        }
        recordsRow = r;
        var todayStr = global.DiyetistanUtil.today();
        recordsEnd = todayStr;
        recordsStart = global.DiyetistanUtil.addDays(todayStr, -29);
        recordsShowAll = false;
        recordsData = null;
        var name = displayName(r);
        recordsRefs.title.textContent = name;
        var uname = r.username ? String(r.username) : "";
        recordsRefs.sub.textContent = uname && uname !== name ? uname : "";
        recordsRefs.sub.hidden = !recordsRefs.sub.textContent;
        closeSheet();
        recordsDlg.showModal();
        loadRecords();
    }

    function closeRecords() {
        recordsRequest++;
        recordsRow = null;
        recordsData = null; // veri bellekte tutulmaz
        if (recordsDlg && recordsDlg.open) {
            recordsRefs.msg.textContent = "";
            recordsRefs.results.textContent = "";
            // Açık kalmış bir takvim bir sonraki açılışta görünmesin.
            Array.prototype.forEach.call(recordsDlg.querySelectorAll(".custom-date-popover"), function (pop) {
                pop.hidden = true;
            });
            Array.prototype.forEach.call(recordsDlg.querySelectorAll(".custom-date-trigger"), function (t) {
                t.setAttribute("aria-expanded", "false");
            });
            recordsDlg.close();
        }
    }

    function backFromRecords() {
        var id = recordsRow && recordsRow.user_id;
        var target = recordsRow;
        (rows || []).forEach(function (x) {
            if (x.user_id === id) {
                target = x;
            }
        });
        closeRecords();
        // Önceki pencerenin "close" olayı işlendikten sonra detay yeniden açılır.
        setTimeout(function () {
            if (active && target) {
                openSheet(target);
            }
        }, 0);
    }

    function buildSheet() {
        sheetDlg = el("dialog", "admin-dialog admin-sheet");
        sheetDlg.setAttribute("aria-labelledby", "admin-sheet-title");
        // Açılışta odak pencerenin kendisinde olur; kapat düğmesinde gereksiz odak halkası görünmez.
        sheetDlg.setAttribute("autofocus", "");
        sheetDlg.tabIndex = -1;
        var box = el("div", "admin-sheet-box");

        box.appendChild(el("div", "admin-sheet-grip"));

        var head = el("div", "admin-sheet-head");
        var headText = el("div", "admin-sheet-head-text");
        var title = el("h2", "admin-sheet-title");
        title.id = "admin-sheet-title";
        var sub = el("p", "admin-sheet-sub");
        headText.appendChild(title);
        headText.appendChild(sub);
        head.appendChild(headText);
        var close = el("button", "button button--secondary button--small button--icon admin-sheet-close");
        close.type = "button";
        close.setAttribute("aria-label", "Kapat");
        var closeIcon = svgIcon("button-icon", "hi-cancel-01");
        closeIcon.setAttribute("aria-hidden", "true");
        close.appendChild(closeIcon);
        close.addEventListener("click", closeSheet);
        head.appendChild(close);
        box.appendChild(head);

        var badges = el("div", "admin-sheet-badges");
        box.appendChild(badges);

        var info = el("dl", "admin-sheet-info");
        function infoRow(label) {
            var row = el("div", "admin-sheet-info-row");
            row.appendChild(el("dt", "", label));
            var dd = el("dd");
            row.appendChild(dd);
            info.appendChild(row);
            return dd;
        }
        var seen = infoRow("Son görülme");
        var opened = infoRow("Son açılış");
        box.appendChild(info);

        var list = el("div", "admin-sheet-actions");
        var records = buildSheetItem("hi-clipboard-list", "Kayıtları gör", "", openRecords);
        var rename = buildSheetItem("hi-pencil-edit-01", "Ad-soyad değiştir", "", renameUser);
        var reset = buildSheetItem("hi-key-01", "Şifre değiştir", "", resetPassword);
        var toggle = buildSheetItem("hi-ban", "Devre dışı bırak", "", toggleDisabled);
        var del = buildSheetItem("hi-delete-02", "Sil", "admin-sheet-item--danger", deleteUser);
        [records, rename, reset, toggle, del].forEach(function (it) {
            list.appendChild(it.button);
        });
        box.appendChild(list);

        sheetDlg.appendChild(box);
        document.body.appendChild(sheetDlg);

        // Arka plana (karartmaya) dokunmak / tıklamak kapatır.
        sheetDlg.addEventListener("click", function (e) {
            if (e.target === sheetDlg) {
                closeSheet();
            }
        });
        sheetDlg.addEventListener("close", function () {
            sheetRow = null;
        });

        sheetRefs = {
            title: title,
            sub: sub,
            badges: badges,
            seen: seen,
            opened: opened,
            records: records,
            rename: rename,
            reset: reset,
            toggle: toggle,
            del: del,
        };
    }

    // Düğmelerin pasif/aktif durumu: işlem sürerken, hedef bilinmiyorsa ya da hesap durumu alınamadıysa pasif.
    function applySheetState() {
        if (!sheetRefs || !sheetRow) {
            return;
        }
        var r = sheetRow;
        sheetRefs.records.button.disabled = !r.user_id;
        sheetRefs.rename.button.disabled = busy || !r.user_id;
        sheetRefs.reset.button.disabled = busy || !r.user_id;
        sheetRefs.toggle.button.disabled = busy || !r.user_id || states === null;
        sheetRefs.toggle.button.title = states === null ? "Hesap durumu alınamadı; sayfayı yenile." : "";
        sheetRefs.del.button.disabled = busy || !r.user_id || !r.username;
    }

    // Pencere içeriğini satırdan (textContent ile) doldurur; liste yenilenince de çağrılır.
    function fillSheet(r) {
        sheetRow = r;
        var name = displayName(r);
        sheetRefs.title.textContent = name;
        var uname = r.username ? String(r.username) : "";
        sheetRefs.sub.textContent = uname && uname !== name ? uname : "";
        sheetRefs.sub.hidden = !sheetRefs.sub.textContent;

        sheetRefs.badges.textContent = "";
        sheetRefs.badges.appendChild(
            el(
                "span",
                "status-badge " + (r.is_online ? "status-badge--success" : "status-badge--neutral"),
                r.is_online ? "Çevrimiçi" : "Çevrimdışı"
            )
        );
        var disabledNow = isDisabledUser(r);
        if (disabledNow) {
            sheetRefs.badges.appendChild(el("span", "status-badge status-badge--warning", "Devre dışı"));
        }

        sheetRefs.seen.textContent = lastSeenText(r);
        sheetRefs.opened.textContent = formatDateTime(r.last_opened_at);

        sheetRefs.toggle.label.textContent = disabledNow ? "Etkinleştir" : "Devre dışı bırak";
        setSvgIcon(sheetRefs.toggle.icon, "admin-sheet-item-icon", disabledNow ? "hi-play" : "hi-ban");
        applySheetState();
    }

    function openSheet(r) {
        if (!sheetDlg) {
            buildSheet();
        }
        fillSheet(r);
        if (!sheetDlg.open) {
            sheetDlg.showModal();
        }
    }

    function closeSheet() {
        if (sheetDlg && sheetDlg.open) {
            sheetDlg.close();
        }
    }

    // Liste yenilendiğinde açık pencere güncel veriyi gösterir; kullanıcı artık yoksa pencere kapanır.
    function syncSheet() {
        if (!sheetDlg || !sheetDlg.open || !sheetRow || rows === null) {
            return;
        }
        var id = sheetRow.user_id;
        var fresh = null;
        rows.forEach(function (x) {
            if (id && x.user_id === id) {
                fresh = x;
            }
        });
        if (!fresh) {
            closeSheet();
            return;
        }
        fillSheet(fresh);
    }

    /* ---------- Kullanıcı ekleme ---------- */
    // auth.js'teki toEmail ile aynı normalizasyon (Türkçe harfler sadeleştirilir); yalnızca
    // yerel kısmı doğrular, e-posta sunucuda (aynı kuralla) birleştirilir.
    var USERNAME_MAP = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" };
    function normalizeUsername(raw) {
        var n = String(raw || "")
            .trim()
            .toLocaleLowerCase("tr")
            .replace(/[çğıöşü]/g, function (c) {
                return USERNAME_MAP[c] || c;
            });
        if (!/^[a-z0-9._-]+$/.test(n) || n.length < 2 || n.length > 64) {
            return null;
        }
        return n;
    }

    function buildUserDialog() {
        userDlg = el("dialog", "admin-dialog admin-user-dialog");
        var form = el("form", "admin-dialog-form");
        form.method = "dialog";
        form.setAttribute("novalidate", "");
        form.appendChild(el("h2", "admin-dialog-title", "Kullanıcı ekle"));
        form.appendChild(el("p", "admin-dialog-message", "Hesap e-posta onaylı açılır; kullanıcıya hiçbir mail gitmez."));

        var userField = el("label", "field");
        userField.appendChild(el("span", "field-label", "Kullanıcı adı"));
        var userInput = el("input", "field-input admin-user-username");
        userInput.type = "text";
        userInput.setAttribute("autocomplete", "off");
        userInput.setAttribute("autocapitalize", "off");
        userInput.setAttribute("spellcheck", "false");
        userField.appendChild(userInput);
        form.appendChild(userField);

        var passField = el("div", "field");
        passField.appendChild(el("span", "field-label", "Şifre"));
        var secret = el("div", "admin-dialog-secret");
        var passInput = el("input", "field-input admin-secret-input");
        passInput.type = "text";
        passInput.setAttribute("autocomplete", "off");
        passInput.setAttribute("autocapitalize", "off");
        passInput.setAttribute("spellcheck", "false");
        passInput.setAttribute("aria-label", "Şifre");
        var gen = el("button", "button button--secondary admin-secret-gen");
        gen.type = "button";
        var genIcon = svgIcon("button-icon", "hi-dice");
        genIcon.setAttribute("aria-hidden", "true");
        gen.appendChild(genIcon);
        gen.appendChild(el("span", "button-label", "Üret"));
        gen.addEventListener("click", function () {
            passInput.value = randomPassword();
            passInput.focus();
            passInput.select();
        });
        var copy = el("button", "button button--secondary admin-secret-copy");
        copy.type = "button";
        var copyIcon = svgIcon("button-icon", "hi-copy-01");
        copyIcon.setAttribute("aria-hidden", "true");
        copy.appendChild(copyIcon);
        copy.appendChild(el("span", "button-label", "Kopyala"));
        copy.addEventListener("click", function () {
            if (!passInput.value) {
                return;
            }
            copyText(passInput.value, passInput).then(function (ok) {
                toast(ok ? "Şifre kopyalandı." : "Kopyalanamadı. Şifreyi elle seçip kopyala.", ok ? "success" : "error");
            });
        });
        secret.appendChild(passInput);
        secret.appendChild(gen);
        secret.appendChild(copy);
        passField.appendChild(secret);
        form.appendChild(passField);

        form.appendChild(el("p", "admin-dialog-error"));

        var actions = el("div", "admin-dialog-actions");
        var cancel = el("button", "button button--secondary admin-dialog-cancel");
        cancel.type = "submit";
        cancel.value = "cancel";
        cancel.appendChild(el("span", "button-label", "Vazgeç"));
        var ok = el("button", "button button--primary admin-dialog-ok");
        ok.type = "submit";
        ok.value = "confirm";
        ok.appendChild(el("span", "button-label", "Kullanıcı ekle"));
        actions.appendChild(cancel);
        actions.appendChild(ok);
        form.appendChild(actions);

        // Enter, "Vazgeç"i değil onay düğmesini tetikler.
        [userInput, passInput].forEach(function (inp) {
            inp.addEventListener("keydown", function (e) {
                if (e.key === "Enter") {
                    e.preventDefault();
                    ok.click();
                }
            });
        });

        // Kullanıcı adı ve şifre doldurulmadan ya da geçersizse pencere kapanmaz.
        form.addEventListener("submit", function (e) {
            var submitter = e.submitter;
            if (!submitter || submitter.value !== "confirm") {
                return;
            }
            var err = userDlg.querySelector(".admin-dialog-error");
            var uname = normalizeUsername(userInput.value);
            var pass = passInput.value;
            var message = null;
            if (!uname) {
                message = "Kullanıcı adında yalnızca harf, rakam, nokta, tire ve alt çizgi olabilir.";
            } else if (pass.length < 6 || pass.length > 72) {
                message = "Şifre en az 6 karakter olmalı.";
            }
            if (message) {
                e.preventDefault();
                err.textContent = message;
                err.hidden = false;
            }
        });

        userDlg.appendChild(form);
        document.body.appendChild(userDlg);
    }

    // Vazgeçilirse null; onaylanırsa { username, password } döner.
    function openUserDialog() {
        return new Promise(function (resolve) {
            if (!userDlg) {
                buildUserDialog();
            }
            var userInput = userDlg.querySelector(".admin-user-username");
            var passInput = userDlg.querySelector(".admin-secret-input");
            var errBox = userDlg.querySelector(".admin-dialog-error");
            userInput.value = "";
            passInput.value = "";
            errBox.textContent = "";
            errBox.hidden = true;
            userDlg.returnValue = "";
            var onClose = function () {
                userDlg.removeEventListener("close", onClose);
                var result =
                    userDlg.returnValue === "confirm"
                        ? { username: normalizeUsername(userInput.value), password: passInput.value }
                        : null;
                userInput.value = "";
                passInput.value = ""; // şifre DOM'dan silinir
                resolve(result);
            };
            userDlg.addEventListener("close", onClose);
            userDlg.showModal();
            userInput.focus();
        });
    }

    function addUser() {
        if (busy) {
            return;
        }
        openUserDialog().then(function (r) {
            if (!r) {
                return;
            }
            setBusy(true);
            callFunction({ action: "create_user", username: r.username, password: r.password }).then(function (res) {
                setBusy(false);
                if (!res.ok) {
                    toast(res.message, "error");
                    return;
                }
                toast("Kullanıcı eklendi.", "success");
                load();
            });
        });
    }

    /* ---------- Çizim ---------- */
    function buildSection() {
        section = el("section", "admin-page");
        section.setAttribute("data-page-section", "admin");
        section.hidden = true;

        var header = el("header", "page-header");
        var text = el("div", "page-header-text");
        text.appendChild(el("h1", "page-header-title", "Yönetim"));
        text.appendChild(el("p", "page-header-description", "Uygulama yönetimi araçları."));
        header.appendChild(text);
        section.appendChild(header);

        var card = el("section", "card");
        var cardHeader = el("header", "card-header admin-card-header");
        cardHeader.appendChild(el("h2", "card-header-title", "Kullanıcılar"));
        var tools = el("div", "admin-toolbar");
        summaryEl = el("span", "admin-summary", "");
        summaryEl.setAttribute("role", "status");
        summaryEl.setAttribute("aria-live", "polite");
        refreshBtn = el("button", "button button--secondary");
        refreshBtn.type = "button";
        var icon = svgIcon("button-icon", "hi-refresh");
        icon.setAttribute("aria-hidden", "true");
        refreshBtn.appendChild(icon);
        refreshBtn.appendChild(el("span", "button-label", "Yenile"));
        refreshBtn.addEventListener("click", function () {
            load(true);
        });
        addUserBtn = el("button", "button button--primary");
        addUserBtn.type = "button";
        var addIcon = svgIcon("button-icon", "hi-user-add-01");
        addIcon.setAttribute("aria-hidden", "true");
        addUserBtn.appendChild(addIcon);
        addUserBtn.appendChild(el("span", "button-label", "Kullanıcı ekle"));
        addUserBtn.addEventListener("click", function () {
            addUser();
        });
        tools.appendChild(summaryEl);
        tools.appendChild(addUserBtn);
        tools.appendChild(refreshBtn);
        cardHeader.appendChild(tools);
        card.appendChild(cardHeader);

        var body = el("div", "card-body");

        // Filtre satırı liste alanının DIŞINDA durur; otomatik yenileme yazıyı ve imleci bozmaz.
        var filters = el("div", "admin-filters");
        var searchField = el("div", "field admin-search");
        searchEl = el("input", "field-input");
        searchEl.type = "search";
        searchEl.placeholder = "Ad veya kullanıcı adı ara";
        searchEl.setAttribute("aria-label", "Kullanıcı ara");
        searchEl.setAttribute("autocomplete", "off");
        searchEl.addEventListener("input", function () {
            filterText = searchEl.value;
            draw();
        });
        searchField.appendChild(searchEl);
        filters.appendChild(searchField);

        segEl = el("div", "segmented admin-segmented");
        segEl.setAttribute("data-segmented", "admin-status");
        segEl.setAttribute("role", "group");
        segEl.setAttribute("aria-label", "Durum filtresi");
        [
            ["all", "Tümü"],
            ["online", "Çevrimiçi"],
            ["offline", "Çevrimdışı"],
        ].forEach(function (o) {
            var b = el("button", "segmented-button", o[1]);
            b.type = "button";
            b.setAttribute("data-value", o[0]);
            segEl.appendChild(b);
        });
        // app.js belge düzeyinde .segmented-button tıklamalarını dinler (Genel Bakış/Raporlar aralığı);
        // buradaki tıklamalar ona ulaşıp o ayarları değiştirmesin.
        segEl.addEventListener("click", function (e) {
            e.stopPropagation();
            var b = e.target.closest(".segmented-button");
            if (!b) {
                return;
            }
            filterStatus = b.getAttribute("data-value");
            syncSegmented();
            draw();
        });
        syncSegmented();
        filters.appendChild(segEl);
        body.appendChild(filters);

        // Masaüstünde "x çevrimiçi / y kullanıcı" filtre satırının sağında (dikeyde ortalı) durur;
        // mobilde eski yerinde (kart başlığındaki araç çubuğu) kalır.
        var desktopMq = global.matchMedia("(min-width: 881px)");
        function placeSummary() {
            if (desktopMq.matches) {
                filters.appendChild(summaryEl);
            } else {
                tools.insertBefore(summaryEl, tools.firstChild);
            }
        }
        placeSummary();
        if (desktopMq.addEventListener) {
            desktopMq.addEventListener("change", placeSummary);
        } else if (desktopMq.addListener) {
            desktopMq.addListener(placeSummary);
        }

        listEl = el("div", "admin-list");
        body.appendChild(listEl);
        card.appendChild(body);
        section.appendChild(card);
        section.appendChild(buildNotifyCard());
        section.appendChild(buildFeedbackCard());
        section.appendChild(buildAuditCard());

        main.appendChild(section);

        // Sayfadan çıkılınca (bölüm gizlenince) zamanlayıcıyı durdur.
        new MutationObserver(function () {
            if (section.hidden) {
                deactivate();
            }
        }).observe(section, { attributes: true, attributeFilter: ["hidden"] });
    }

    // Kenar çubuğu linki HTML'de yoktur; yalnızca admin'de buradan eklenir (user hiç görmez).
    function buildNavLink() {
        var nav = document.querySelector(".app-sidebar-nav");
        if (!nav || nav.querySelector('[data-nav="admin"]')) {
            return;
        }
        var a = el("a", "app-sidebar-nav-link");
        a.href = "#admin";
        a.setAttribute("data-nav", "admin");
        var icon = svgIcon("app-sidebar-nav-link-icon", "hi-shield-user");
        icon.setAttribute("aria-hidden", "true");
        a.appendChild(icon);
        a.appendChild(el("span", "app-sidebar-nav-link-label", "Yönetim"));
        if (global.location.hash === "#admin") {
            a.classList.add("app-sidebar-nav-link--active");
        }
        nav.appendChild(a);
    }

    function cell(label, cls) {
        var td = el("td", cls || "");
        td.setAttribute("data-label", label);
        return td;
    }

    // Uygulamanın geri kalanındaki gri/pulse iskelet görünümüyle tutarlı olsun diye
    // aynı "skeleton-pulse" animasyonunu (style.css) kullanan sahte bir çubuk döndürür.
    function skeletonBar(width) {
        var bar = el("span", "admin-skeleton-bar");
        bar.style.width = width;
        bar.setAttribute("aria-hidden", "true");
        return bar;
    }

    function drawSkeleton() {
        summaryEl.textContent = "";
        summaryEl.appendChild(skeletonBar("140px"));

        var wrap = el("div", "data-table-wrap admin-table-wrap");
        wrap.setAttribute("aria-busy", "true");
        wrap.setAttribute("aria-label", "Kullanıcı listesi yükleniyor");
        var table = el("table", "data-table admin-table");
        var thead = el("thead");
        var hr = el("tr");
        ["Kullanıcı", "Durum", "Son görülme", "Son açılış"].forEach(function (t) {
            hr.appendChild(el("th", "", t));
        });
        thead.appendChild(hr);
        table.appendChild(thead);

        var tbody = el("tbody");
        for (var i = 0; i < 5; i++) {
            var tr = el("tr", "admin-row admin-row--skeleton");
            var tdName = cell("Kullanıcı", "admin-cell-name");
            tdName.appendChild(skeletonBar("70%"));
            tr.appendChild(tdName);
            var tdState = cell("Durum", "admin-cell-state");
            tdState.appendChild(skeletonBar("60px"));
            tr.appendChild(tdState);
            var tdSeen = cell("Son görülme");
            tdSeen.appendChild(skeletonBar("90px"));
            tr.appendChild(tdSeen);
            var tdOpen = cell("Son açılış");
            tdOpen.appendChild(skeletonBar("90px"));
            tr.appendChild(tdOpen);
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        listEl.appendChild(wrap);
    }

    function draw() {
        syncSheet();
        listEl.textContent = "";
        if (rows === null) {
            drawSkeleton();
            return;
        }
        var sorted = sortRows(rows);
        var online = sorted.filter(function (r) {
            return r.is_online;
        }).length;
        var filtered = sorted.filter(matches);
        summaryEl.textContent =
            online + " çevrimiçi / " + sorted.length + " kullanıcı" + (isFiltered() ? " · " + filtered.length + " sonuç" : "");
        if (!sorted.length) {
            listEl.appendChild(emptyState("Henüz kullanıcı yok", "Kayıtlı kullanıcı bulunamadı."));
            return;
        }
        if (!filtered.length) {
            var none = emptyState("Eşleşen kullanıcı yok", "Aramayı ya da durum filtresini değiştir.");
            var clear = el("button", "button button--secondary");
            clear.type = "button";
            clear.appendChild(el("span", "button-label", "Filtreyi temizle"));
            clear.addEventListener("click", function () {
                resetFilters();
                draw();
                searchEl.focus();
            });
            none.appendChild(clear);
            listEl.appendChild(none);
            return;
        }

        var wrap = el("div", "data-table-wrap admin-table-wrap");
        var table = el("table", "data-table admin-table");
        var thead = el("thead");
        var hr = el("tr");
        ["Kullanıcı", "Durum", "Son görülme", "Son açılış"].forEach(function (t) {
            hr.appendChild(el("th", "", t));
        });
        thead.appendChild(hr);
        table.appendChild(thead);

        var tbody = el("tbody");
        filtered.forEach(function (r) {
            var tr = el("tr", "admin-row" + (r.is_online ? " admin-row--online" : ""));
            // Satırın her yerine tıklamak işlemler penceresini açar; klavye için ad hücresinde gerçek bir düğme var.
            tr.addEventListener("click", function () {
                openSheet(r);
            });

            var tdName = cell("Kullanıcı", "admin-cell-name");
            var openBtn = el("button", "admin-row-open");
            openBtn.type = "button";
            openBtn.setAttribute("aria-haspopup", "dialog");
            openBtn.setAttribute("aria-label", displayName(r) + " için işlemleri aç");
            openBtn.appendChild(el("span", "admin-row-open-name", displayName(r)));
            var chevron = svgIcon("admin-row-open-chevron", "hi-arrow-right-01");
            chevron.setAttribute("aria-hidden", "true");
            openBtn.appendChild(chevron);
            tdName.appendChild(openBtn);
            if (r.username) {
                tdName.title = String(r.username);
            }
            tr.appendChild(tdName);

            var tdState = cell("Durum", "admin-cell-state");
            tdState.appendChild(
                el(
                    "span",
                    "status-badge " + (r.is_online ? "status-badge--success" : "status-badge--neutral"),
                    r.is_online ? "Çevrimiçi" : "Çevrimdışı"
                )
            );
            if (isDisabledUser(r)) {
                tdState.appendChild(el("span", "status-badge status-badge--warning", "Devre dışı"));
            }
            tr.appendChild(tdState);

            var tdSeen = cell("Son görülme");
            tdSeen.textContent = lastSeenText(r);
            tr.appendChild(tdSeen);

            var tdOpen = cell("Son açılış");
            tdOpen.textContent = formatDateTime(r.last_opened_at);
            tr.appendChild(tdOpen);

            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        wrap.appendChild(table);
        listEl.appendChild(wrap);
    }

    function drawError() {
        listEl.textContent = "";
        summaryEl.textContent = "";
        listEl.appendChild(emptyState("Liste alınamadı", "Bağlantını kontrol edip Yenile düğmesine bas."));
    }

    /* ---------- Veri ---------- */
    function fail(err) {
        console.error("Kullanıcı listesi alınamadı:", err);
        // Eski liste varsa ekranda kalır; hata bildirimi art arda tekrarlanmaz.
        if (rows === null) {
            drawError();
        }
        if (!errorShown) {
            errorShown = true;
            toast("Kullanıcı listesi alınamadı.", "error");
        }
    }

    function load(refreshStates) {
        if (!active) {
            return;
        }
        if (loading) {
            // Süren bir yükleme varken istenen tam yenileme (işlem sonrası) sıraya alınır.
            if (refreshStates === true) {
                reloadQueued = true;
            }
            return;
        }
        loading = true;
        refreshBtn.disabled = true;
        if (rows === null) {
            draw();
        }
        var done = function () {
            loading = false;
            refreshBtn.disabled = busy;
            if (addUserBtn) {
                addUserBtn.disabled = busy;
            }
            if (reloadQueued) {
                reloadQueued = false;
                setTimeout(function () {
                    load(true);
                }, 0);
            }
        };
        try {
            Promise.resolve(sb.client.from("profile_status").select("*")).then(
                function (res) {
                    done();
                    if (!active) {
                        return;
                    }
                    if (!res || res.error) {
                        fail(res && res.error ? res.error.message : "Boş yanıt");
                        return;
                    }
                    errorShown = false;
                    rows = Array.isArray(res.data) ? res.data : [];
                    draw();
                    // Devre dışı durumu pahalı bir sunucu çağrısıdır: ilkte, elle yenilemede ve işlemlerden sonra alınır.
                    if (refreshStates === true || states === null) {
                        fetchStates();
                    }
                },
                function (e) {
                    done();
                    if (active) {
                        fail(e);
                    }
                }
            );
        } catch (e) {
            done();
            fail(e);
        }
    }

    /* ---------- Etkinlik (sayfa açık mı) ---------- */
    function stopTimer() {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    }

    function startTimer() {
        stopTimer();
        timer = setInterval(function () {
            if (active && document.visibilityState === "visible") {
                load();
            }
        }, REFRESH_MS);
    }

    function activate() {
        if (active) {
            return;
        }
        active = true;
        errorShown = false;
        load(true);
        loadFeedback(false);
        loadAuditLog(false);
        startTimer();
    }

    function deactivate() {
        active = false;
        stopTimer();
        closeSheet();
        closeRecords();
        closeFeedbackDialog();
        closeAuditDialog();
        resetFilters();
        resetFeedbackFilters();
        resetAuditFilters();
    }

    document.addEventListener("visibilitychange", function () {
        if (!active) {
            return;
        }
        if (document.visibilityState === "visible") {
            load();
            startTimer();
        } else {
            stopTimer();
        }
    });

    buildSection();
    buildNavLink();

    // app.js her yeniden çizimde çağırır; sayfa zaten etkinse bir şey yapmaz.
    global.DiyetistanAdmin = {
        render: function () {
            if (!section || section.hidden) {
                return;
            }
            activate();
        },
    };
})(window);
