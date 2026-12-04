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
    var SCRIPTS = [
        "assets/js/storage.js",
        "assets/js/database.js",
        "assets/js/charts.js",
        "assets/js/app.js",
    ];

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

    global.DiyetistanSync = {
        push: function () {
            setDirty(true);
            schedule();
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
        var page = PAGE_NAMES.indexOf(hash) !== -1 ? hash : "overview";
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
        global.__DIYETISTAN_USER = userId;
        dataKey = "diyetistan.data." + userId;
        dirtyKey = "diyetistan.dirty." + userId;
        var username = String(session.user.email || "").split("@")[0];
        revealShell();
        pullData()
            .catch(function (e) {
                console.error("Bulut verisi alınamadı:", e);
            })
            .then(function () {
                loadScripts(SCRIPTS, function () {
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
