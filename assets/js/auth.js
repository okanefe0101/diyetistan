/* ==========================================================================
   auth.js
   Kullanıcı adı + şifre girişi (Supabase Auth) ve verinin bulutla eşitlenmesi.
   Giriş yapılmadan storage.js / app.js yüklenmez.
========================================================================== */
(function (global) {
    "use strict";

    var cfg = global.DIYETISTAN_CONFIG || {};
    var TABLE = "user_data";
    var PUSH_DELAY = 1500;
    // admin.js yalnızca admin kullanıcıda, app.js'ten ÖNCE yüklenir (bölüm app.js açılırken hazır olmalı).
    // presence.js her kullanıcıda, app.js'ten SONRA yüklenir (DiyetistanStore'a ihtiyaç duyar).
    // notifications.js (yönetici bildirimleri) her kullanıcıda, presence.js'ten ÖNCE yüklenir (presence onu çağırır).
    // !!! ÖNEMLİ (YAPAY ZEKA VE GELİŞTİRİCİ İÇİN): Aşağıdaki listedeki bir dosya değişirse onun ?v=N numarasını 1 artır.
    // Her değişiklikte ayrıca index.html'deki DIYETISTAN_BUILD ile version.json'daki "build" sayısını AYNI sayıya artır.
    // Ana ekran kısayolunda yenileme yolu yoktur; bu sayılar artmazsa kullanıcılar "Yeni sürüm hazır" penceresini görmez ve eski sürümde kalır.
    // !!! ZİNCİR: Bu dosyanın (auth.js) KENDİSİ değişirse index.html'deki "auth.js?v=N" numarası da artmalıdır; yoksa tarayıcı eski auth.js'i
    // önbellekten alır, eski listeyi çalıştırır ve yeni app.js hiç yüklenmez. Ayrıntı ve kontrol listesi: index.html başındaki yorum.
    function buildScripts(isAdmin) {
        var list = ["assets/js/storage.js?v=18", "assets/js/database.js?v=43", "assets/js/charts.js?v=3", "assets/js/snow.js?v=2"];
        if (isAdmin) {
            list.push("assets/js/admin.js?v=27");
        }
        list.push("assets/js/friends.js?v=15", "assets/js/app.js?v=41", "assets/js/notifications.js?v=2", "assets/js/presence.js?v=4", "assets/js/feedback.js?v=4");
        return list;
    }

    var $ = function (id) {
        return document.getElementById(id);
    };
    var client = null;
    var userId = null;
    var dataKey = null;
    var dirtyKey = null;
    var timer = null;
    var pushing = false;
    var started = false;
    var userEmail = null;
    var isAdmin = false;

    // Türkçe karakterleri sadeleştirir; e-posta adresi yalnızca ASCII olabilir.
    function toEmail(name) {
        var map = { ç: "c", ğ: "g", ı: "i", i̇: "i", ö: "o", ş: "s", ü: "u" };
        var n = String(name || "")
            .trim()
            .toLocaleLowerCase("tr")
            .replace(/[çğıöşü]/g, function (c) {
                return map[c] || c;
            });
        // Tam e-posta yazılırsa olduğu gibi kullanılır (ör. okan@diyetistan.com).
        if (/^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(n)) {
            return n;
        }
        if (!/^[a-z0-9._-]+$/.test(n)) {
            return null;
        }
        return n + "@" + cfg.emailDomain;
    }

    function showError(msg) {
        var el = $("auth-error");
        el.textContent = msg;
        el.hidden = !msg;
    }

    function showForm() {
        $("auth-loading").hidden = true;
        $("auth-form").hidden = false;
        $("auth-user").focus();
    }

    function fatal(msg) {
        $("auth-loading").hidden = false;
        $("auth-loading").textContent = msg;
        $("auth-form").hidden = true;
    }

    /* ---------- Bulut eşitleme ---------- */
    function setDirty(v) {
        try {
            if (v) {
                global.localStorage.setItem(dirtyKey, "1");
            } else {
                global.localStorage.removeItem(dirtyKey);
            }
        } catch (e) {
            /* yok say */
        }
    }

    function isDirty() {
        try {
            return global.localStorage.getItem(dirtyKey) === "1";
        } catch (e) {
            return false;
        }
    }

    function flush() {
        clearTimeout(timer);
        timer = null;
        if (pushing || !client || !userId) {
            return;
        }
        var raw = null;
        try {
            raw = global.localStorage.getItem(dataKey);
        } catch (e) {
            raw = null;
        }
        if (raw === null) {
            return;
        }
        var parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            return;
        }
        pushing = true;
        client
            .from(TABLE)
            .upsert({ user_id: userId, data: parsed, updated_at: new Date().toISOString() })
            .then(function (res) {
                pushing = false;
                if (res.error) {
                    console.error("Bulut kaydı başarısız:", res.error.message);
                    return;
                }
                // Gönderim sırasında yeni değişiklik olduysa işaret kalır ve tekrar denenir.
                var now = null;
                try {
                    now = global.localStorage.getItem(dataKey);
                } catch (e) {
                    now = raw;
                }
                if (now === raw) {
                    setDirty(false);
                } else {
                    schedule();
                }
            })
            .catch(function (e) {
                pushing = false;
                console.error("Bulut kaydı başarısız:", e);
            });
    }

    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(flush, PUSH_DELAY);
    }

    // Güncelleme penceresi için: bekleyen değişikliği göndermeyi dener ve en fazla maxMs bekler.
    // Gönderim başarısızsa ya da internet yoksa beklemeden sonuç döner (dirty işareti korunur, veri yerelde kalır).
    // Tekrar deneme döngüsü yoktur: en fazla bir gönderim denenir. Sonuç: true = buluta gitti / bekleyen yok.
    function flushWait(maxMs) {
        return new Promise(function (resolve) {
            if (!client || !userId || !isDirty()) {
                resolve(!isDirty());
                return;
            }
            var finished = false;
            var finish = function () {
                if (!finished) {
                    finished = true;
                    resolve(!isDirty());
                }
            };
            setTimeout(finish, maxMs);
            flush();
            (function poll() {
                if (finished) {
                    return;
                }
                if (!pushing) {
                    finish();
                    return;
                }
                setTimeout(poll, 100);
            })();
        });
    }

    global.DiyetistanSync = {
        flushWait: flushWait,
        push: function () {
            setDirty(true);
            schedule();
        },
        // Bekleyen değişikliği zamanlayıcıyı beklemeden gönderir (uygulama arka plana giderken app.js çağırır).
        // Gönderim sürüyorsa (pushing) ya da hata olursa dirty işareti korunur; sonraki açılışta yeniden denenir.
        flush: function () {
            if (isDirty()) {
                flush();
            }
        },
    };

    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden" && isDirty()) {
            flush();
        }
    });
    global.addEventListener("pagehide", function () {
        if (isDirty()) {
            flush();
        }
    });
    global.addEventListener("online", function () {
        if (isDirty()) {
            flush();
        }
    });

    /* Bulutta kayıt varsa onu, yerelde gönderilmemiş değişiklik varsa onu esas alır. */
    function pullData() {
        return client
            .from(TABLE)
            .select("data")
            .eq("user_id", userId)
            .maybeSingle()
            .then(function (res) {
                if (res.error) {
                    throw res.error;
                }
                var local = null;
                try {
                    local = global.localStorage.getItem(dataKey);
                } catch (e) {
                    local = null;
                }
                if (res.data && res.data.data && !(isDirty() && local !== null)) {
                    try {
                        global.localStorage.setItem(dataKey, JSON.stringify(res.data.data));
                    } catch (e) {
                        /* yerel önbellek yazılamadı */
                    }
                } else if (local !== null && !res.data) {
                    setDirty(true);
                }
            });
    }

    /* ---------- Oturum doğrulama ---------- */
    // Sunucuya sorar: hesap silinmiş ya da geçersizse oturum kapatılır. Ağ hatalarında oturuma dokunulmaz.
    function checkUser() {
        return client.auth
            .getUser()
            .then(function (res) {
                var err = res && res.error;
                if (err && err.status >= 400 && err.status < 500 && err.status !== 429) {
                    return false;
                }
                return true;
            })
            .catch(function () {
                return true;
            });
    }

    function kick(id) {
        try {
            if (id) {
                global.localStorage.removeItem("diyetistan.data." + id);
                global.localStorage.removeItem("diyetistan.backup." + id);
                global.localStorage.removeItem("diyetistan.corrupt." + id);
                global.localStorage.removeItem("diyetistan.premigration." + id);
                global.localStorage.removeItem("diyetistan.dirty." + id);
            }
        } catch (e) {
            /* yok say */
        }
        client.auth
            .signOut({ scope: "local" })
            .catch(function () {})
            .then(function () {
                global.location.reload();
            });
    }

    function watchSession() {
        var run = function () {
            checkUser().then(function (ok) {
                if (!ok) {
                    kick(userId);
                }
            });
        };
        setInterval(run, 5 * 60 * 1000);
        document.addEventListener("visibilitychange", function () {
            if (document.visibilityState === "visible") {
                run();
            }
        });
    }

    /* ---------- Uygulamayı başlat ---------- */
    function loadScripts(list, done) {
        if (!list.length) {
            done();
            return;
        }
        var s = document.createElement("script");
        s.src = list[0];
        s.onload = function () {
            loadScripts(list.slice(1), done);
        };
        s.onerror = function () {
            document.body.classList.add("auth-locked");
            document.body.classList.remove("app-loading");
            $("auth").hidden = false;
            $("auth").classList.remove("auth--leaving");
            fatal("Uygulama dosyaları yüklenemedi. Sayfayı yenileyin.");
        };
        document.body.appendChild(s);
    }

    function addLogout(username) {
        var side = document.querySelector(".app-sidebar");
        if (!side || $("auth-logout")) {
            return;
        }
        var box = document.createElement("div");
        box.className = "auth-session";
        var who = document.createElement("span");
        who.className = "auth-session-name";
        who.textContent = username;
        who.setAttribute("role", "button");
        who.tabIndex = 0;
        who.title = "Hesabım";
        who.addEventListener("click", openProfile);
        who.addEventListener("keydown", function (e) {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                openProfile();
            }
        });
        var btn = document.createElement("button");
        btn.type = "button";
        btn.id = "auth-logout";
        btn.className = "auth-session-button";
        btn.textContent = "Çıkış yap";
        btn.addEventListener("click", function () {
            btn.disabled = true;
            var go = function () {
                client.auth.signOut().then(function () {
                    global.location.reload();
                });
            };
            if (isDirty()) {
                flush();
                setTimeout(go, 800);
            } else {
                go();
            }
        });
        box.appendChild(who);
        box.appendChild(btn);
        side.appendChild(box);
    }

    // Giriş başarılı olur olmaz modalı kapatıp uygulama kabuğunu (kenar çubuğu,
    // sayfa düzeni) hemen gösterir; veriye bağlı alanlar app.css'teki
    // "app-loading" sınıfı sayesinde skeleton (soluk/pulsing) görünür.
    // Böylece kullanıcı projeyi anında görür, sadece içerik birazdan dolar.
    var PAGE_NAMES = ["overview", "daily", "weight", "reports", "settings"];

    function revealShell() {
        var hash = String(global.location.hash || "").replace("#", "");
        // "admin" yalnızca admin kullanıcı için geçerli bir sayfadır.
        var names = isAdmin ? PAGE_NAMES.concat("admin") : PAGE_NAMES;
        var page = names.indexOf(hash) !== -1 ? hash : "overview";
        document.querySelectorAll("[data-page-section]").forEach(function (el) {
            el.hidden = el.getAttribute("data-page-section") !== page;
        });
        document.querySelectorAll("[data-nav]").forEach(function (link) {
            link.classList.toggle("app-sidebar-nav-link--active", link.getAttribute("data-nav") === page);
        });
        document.body.classList.remove("auth-locked");
        document.body.classList.add("app-loading");
        var authEl = $("auth");
        authEl.classList.add("auth--leaving");
        setTimeout(function () {
            authEl.hidden = true;
        }, 250);
    }

    function start(session) {
        if (started) {
            return;
        }
        started = true;
        userId = session.user.id;
        userEmail = session.user.email;
        global.__DIYETISTAN_USER = userId;
        // Diğer dosyalara açılan köprü. Rol yalnızca arayüzü göstermek içindir; asıl güvenlik RLS'tedir.
        var meta = session.user.app_metadata || {};
        isAdmin = meta.role === "admin";
        global.DiyetistanSupabase = { client: client, userId: userId, isAdmin: isAdmin };
        dataKey = "diyetistan.data." + userId;
        dirtyKey = "diyetistan.dirty." + userId;
        var username = String(session.user.email || "").split("@")[0];
        revealShell();
        // YILBASI-BASLA: tema sınıfı yalnızca giriş yapıldıktan sonra eklenir (giriş ekranı etkilenmez).
        document.documentElement.classList.add("theme-newyear");
        // YILBASI-BITIS
        pullData()
            .catch(function (e) {
                console.error("Bulut verisi alınamadı:", e);
            })
            .then(function () {
                loadScripts(buildScripts(isAdmin), function () {
                    addLogout(username);
                    watchSession();
                    if (isDirty()) {
                        flush();
                    }
                    // Gerçek içerik app.js tarafından senkron olarak basıldı; skeleton kalkar.
                    document.body.classList.remove("app-loading");
                });
            });
    }

    /* ---------- Şifre değiştirme ---------- */
    function passwordError(err) {
        var m = String((err && err.message) || "").toLowerCase();
        if (m.indexOf("different from the old") !== -1) {
            return "Yeni şifre mevcut şifreyle aynı olamaz.";
        }
        if (m.indexOf("at least") !== -1 || m.indexOf("weak") !== -1) {
            return "Yeni şifre çok kısa ya da zayıf. En az 6 karakter kullanın.";
        }
        if (err && err.status === 429) {
            return "Çok fazla deneme yapıldı. Biraz bekleyip tekrar deneyin.";
        }
        return "Şifre değiştirilemedi. Lütfen tekrar deneyin.";
    }

    function changePassword(current, next) {
        if (!client || !userEmail) {
            return Promise.resolve({ ok: false, message: "Oturum bulunamadı. Sayfayı yenileyin." });
        }
        // 1) Mevcut şifreyi doğrula
        return client.auth
            .signInWithPassword({ email: userEmail, password: current })
            .then(function (res) {
                if (res.error) {
                    if (res.error.status === 429) {
                        return { ok: false, message: passwordError(res.error) };
                    }
                    return { ok: false, message: "Mevcut şifre hatalı." };
                }
                // 2) Yeni şifreyi kaydet
                return client.auth.updateUser({ password: next }).then(function (r) {
                    if (r.error) {
                        return { ok: false, message: passwordError(r.error) };
                    }
                    // 3) Diğer cihazlardaki oturumları kapat (bu cihaz açık kalır)
                    return client.auth
                        .signOut({ scope: "others" })
                        .catch(function () {})
                        .then(function () {
                            return { ok: true };
                        });
                });
            })
            .catch(function () {
                return { ok: false, message: "Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edin." };
            });
    }

    /* ---------- Hesabım penceresi ---------- */
    var profileDlg = null;
    var SUPPORT_EMAIL = "okan.yilmaz@acibadem.com";

    function legacyCopy(text) {
        return new Promise(function (resolve, reject) {
            var ta = document.createElement("textarea");
            ta.value = text;
            ta.setAttribute("readonly", "");
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            var ok = false;
            try {
                ok = document.execCommand("copy");
            } catch (e) {
                ok = false;
            }
            document.body.removeChild(ta);
            if (ok) {
                resolve();
            } else {
                reject();
            }
        });
    }
    function copyText(text) {
        if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).catch(function () {
                return legacyCopy(text);
            });
        }
        return legacyCopy(text);
    }

    function buildProfileDialog() {
        var dlg = document.createElement("dialog");
        dlg.className = "profile-dialog";
        dlg.innerHTML =
            '<div class="profile-dialog-box">' +
            '<header class="profile-dialog-header">' +
            '<h2 class="profile-dialog-title">Hesabım</h2>' +
            '<button type="button" class="profile-dialog-close" data-pd-close aria-label="Kapat">&times;</button>' +
            "</header>" +
            '<div class="profile-dialog-row">' +
            '<label class="field"><span class="field-label">Kullanıcı Adı</span>' +
            '<input class="field-input" type="text" data-pd-email disabled /></label>' +
            '<label class="field"><span class="field-label">Ad Soyad</span>' +
            '<input class="field-input" type="text" data-pd-fullname disabled /></label>' +
            "</div>" +
            '<button type="button" class="button button--secondary profile-dialog-toggle" data-pd-toggle>' +
            '<svg class="button-icon icon" aria-hidden="true"><use href="assets/icons/sprite.svg?v=3#hi-key-01"></use></svg><span class="button-label">Şifre değiştir</span></button>' +
            '<p class="profile-dialog-status" data-pd-status role="status" hidden></p>' +
            '<form class="profile-dialog-form" data-pd-form hidden novalidate>' +
            '<label class="field"><span class="field-label">Mevcut şifre</span>' +
            '<input class="field-input" type="password" name="current" autocomplete="current-password" /></label>' +
            '<label class="field"><span class="field-label">Yeni şifre</span>' +
            '<input class="field-input" type="password" name="next" autocomplete="new-password" minlength="6" /></label>' +
            '<label class="field"><span class="field-label">Yeni şifre (tekrar)</span>' +
            '<input class="field-input" type="password" name="repeat" autocomplete="new-password" minlength="6" /></label>' +
            '<div class="profile-dialog-actions">' +
            '<button type="button" class="button button--secondary" data-pd-cancel><span class="button-label">Vazgeç</span></button>' +
            '<button type="submit" class="button button--primary"><span class="button-label">Şifreyi Değiştir</span></button>' +
            "</div></form>" +
            '<div class="profile-dialog-support">' +
            "<span>Destek:</span>" +
            '<button type="button" class="profile-dialog-copy" data-pd-copy aria-label="Destek e-postasını kopyala">' +
            SUPPORT_EMAIL +
            "</button>" +
            '<span class="profile-dialog-tip" data-pd-tip role="status" aria-live="polite">Kopyalandı!</span>' +
            "</div></div>";
        document.body.appendChild(dlg);

        var form = dlg.querySelector("[data-pd-form]");
        var toggle = dlg.querySelector("[data-pd-toggle]");
        var status = dlg.querySelector("[data-pd-status]");

        function say(msg, ok) {
            status.hidden = !msg;
            status.textContent = msg || "";
            status.className = "profile-dialog-status" + (ok ? " profile-dialog-status--ok" : " profile-dialog-status--error");
        }
        function closeForm() {
            form.hidden = true;
            form.reset();
            toggle.hidden = false;
        }

        var tip = dlg.querySelector("[data-pd-tip]");
        var tipTimer = null;
        dlg.querySelector("[data-pd-copy]").addEventListener("click", function () {
            copyText(SUPPORT_EMAIL).then(
                function () {
                    tip.classList.add("profile-dialog-tip--show");
                    clearTimeout(tipTimer);
                    tipTimer = setTimeout(function () {
                        tip.classList.remove("profile-dialog-tip--show");
                    }, 1500);
                },
                function () {}
            );
        });

        dlg.querySelector("[data-pd-close]").addEventListener("click", function () {
            dlg.close();
        });
        dlg.addEventListener("click", function (e) {
            if (e.target === dlg) {
                dlg.close();
            }
        });
        toggle.addEventListener("click", function () {
            say("");
            toggle.hidden = true;
            form.hidden = false;
            form.elements.current.focus();
        });
        dlg.querySelector("[data-pd-cancel]").addEventListener("click", function () {
            say("");
            closeForm();
        });

        form.addEventListener("submit", function (ev) {
            ev.preventDefault();
            var current = form.elements.current.value;
            var next = form.elements.next.value;
            var repeat = form.elements.repeat.value;
            var btn = form.querySelector("button[type=submit]");

            if (!current || !next || !repeat) {
                return say("Tüm alanları doldurun.", false);
            }
            if (next.length < 6) {
                return say("Yeni şifre en az 6 karakter olmalı.", false);
            }
            if (next !== repeat) {
                return say("Yeni şifre ve tekrarı aynı değil.", false);
            }
            if (next === current) {
                return say("Yeni şifre mevcut şifreyle aynı olamaz.", false);
            }
            btn.disabled = true;
            changePassword(current, next).then(function (r) {
                btn.disabled = false;
                if (r.ok) {
                    closeForm();
                    say("Şifren değiştirildi. Diğer cihazlardaki oturumlar kapatıldı.", true);
                } else {
                    say(r.message, false);
                }
            });
        });

        return dlg;
    }

    function openProfile() {
        if (!profileDlg) {
            profileDlg = buildProfileDialog();
        }
        var p = null;
        try {
            p = global.DiyetistanStore && global.DiyetistanStore.get().profile;
        } catch (e) {
            p = null;
        }
        var full = p ? [p.name, p.surname].filter(Boolean).join(" ") : "";
        var shownName = userEmail || "";
        var suffix = "@" + (cfg.emailDomain || "");
        if (cfg.emailDomain && shownName.toLowerCase().slice(-suffix.length) === suffix.toLowerCase()) {
            shownName = shownName.slice(0, -suffix.length);
        }
        profileDlg.querySelector("[data-pd-email]").value = shownName;
        profileDlg.querySelector("[data-pd-fullname]").value = full || "Ayarlar'dan eklenebilir";

        var form = profileDlg.querySelector("[data-pd-form]");
        form.hidden = true;
        form.reset();
        profileDlg.querySelector("[data-pd-toggle]").hidden = false;
        profileDlg.querySelector("[data-pd-status]").hidden = true;

        profileDlg.querySelector("[data-pd-tip]").classList.remove("profile-dialog-tip--show");
        profileDlg.showModal();
    }

    /* ---------- Giriş formu ---------- */
    function onSubmit(ev) {
        ev.preventDefault();
        showError("");
        var email = toEmail($("auth-user").value);
        var pass = $("auth-pass").value;
        if (!email || !pass) {
            showError("Kullanıcı adı ve şifre gerekli. Kullanıcı adında yalnızca harf, rakam, nokta, tire ve alt çizgi olabilir (ya da tam e-posta adresini yazın).");
            return;
        }
        var btn = $("auth-submit");
        btn.disabled = true;
        btn.textContent = "Giriş yapılıyor…";
        client.auth
            .signInWithPassword({ email: email, password: pass })
            .then(function (res) {
                if (res.error || !res.data || !res.data.session) {
                    btn.disabled = false;
                    btn.textContent = "Giriş yap";
                    showError("Kullanıcı adı veya şifre hatalı.");
                    return;
                }
                start(res.data.session);
            })
            .catch(function () {
                btn.disabled = false;
                btn.textContent = "Giriş yap";
                showError("Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edin.");
            });
    }

    function init() {
        if (!global.supabase || !cfg.supabaseUrl || /BURAYA/.test(cfg.supabaseUrl)) {
            fatal("Yapılandırma eksik: Supabase adresi tanımlı değil ya da kütüphane yüklenemedi.");
            return;
        }
        client = global.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
            auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
        });
        $("auth-form").addEventListener("submit", onSubmit);
        var passInput = $("auth-pass");
        var passToggle = $("auth-pass-toggle");
        passToggle.addEventListener("click", function () {
            var show = passInput.type === "password";
            passInput.type = show ? "text" : "password";
            passToggle.setAttribute("aria-label", show ? "Şifreyi gizle" : "Şifreyi göster");
            passToggle.setAttribute("aria-pressed", show ? "true" : "false");
            passToggle.querySelector("use").setAttribute("href", "assets/icons/sprite.svg?v=3#" + (show ? "hi-view-off" : "hi-view"));
            passInput.focus();
        });
        var supportTip = $("auth-support-tip");
        var supportTimer = null;
        $("auth-support-copy").addEventListener("click", function () {
            copyText(SUPPORT_EMAIL).then(
                function () {
                    supportTip.classList.add("auth-support-tip--show");
                    clearTimeout(supportTimer);
                    supportTimer = setTimeout(function () {
                        supportTip.classList.remove("auth-support-tip--show");
                    }, 1500);
                },
                function () {}
            );
        });
        client.auth.onAuthStateChange(function (event) {
            if (event === "SIGNED_OUT" && started) {
                global.location.reload();
            }
        });
        client.auth
            .getSession()
            .then(function (res) {
                if (res.data && res.data.session) {
                    var sess = res.data.session;
                    checkUser().then(function (ok) {
                        if (ok) {
                            start(sess);
                        } else {
                            kick(sess.user && sess.user.id);
                        }
                    });
                } else {
                    showForm();
                }
            })
            .catch(function () {
                showForm();
            });
    }

    init();
})(window);
