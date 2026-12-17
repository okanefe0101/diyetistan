/* ==========================================================================
   storage.js
   Merkezi veri modeli, LocalStorage erişimi, doğrulama, JSON/CSV işlemleri
   ve arayüzden bağımsız hesaplamalar. Klasik script olarak yüklenir.
========================================================================== */
(function (global) {
    "use strict";

    // Giriş yapan kullanıcıya göre ayrılmış anahtarlar: aynı tarayıcıda farklı hesapların verisi karışmaz.
    var USER_SUFFIX = global.__DIYETISTAN_USER ? "." + global.__DIYETISTAN_USER : "";
    var STORAGE_KEY = "diyetistan.data" + USER_SUFFIX;
    var BACKUP_KEY = "diyetistan.backup" + USER_SUFFIX;
    var CORRUPT_KEY = "diyetistan.corrupt" + USER_SUFFIX;
    // Veri sürümü 1'den 2'ye geçerken, dönüştürülmeden önceki ham kayıt burada saklanır.
    var PREMIGRATION_KEY = "diyetistan.premigration" + USER_SUFFIX;
    // Proje adı Kilo Takip iken kullanılan anahtarlar ve yedek kimliği; mevcut veri ve eski yedekler bunlarla gelir.
    var LEGACY_KEYS = USER_SUFFIX
        ? []
        : [
              ["kiloTakip.data", STORAGE_KEY],
              ["kiloTakip.backup", BACKUP_KEY],
              ["kiloTakip.corrupt", CORRUPT_KEY],
          ];
    var LEGACY_APP_ID = "kilo-takip";
    // Sürüm 2: ana öğünler sabit (Kahvaltı, Öğle Yemeği, Akşam Yemeği) ve tek Ara Öğün; öğün sayısı ayarları kalktı.
    var DATA_VERSION = 2;
    var APP_ID = "diyetistan";
    // Sabit öğün düzeni: gün kaydında meals[0..2] sırasıyla Kahvaltı, Öğle Yemeği, Akşam Yemeği; snacks[0] Ara Öğün.
    // MAX değerleri yalnızca eski kayıtlardaki fazla (dolu) öğünleri korumak içindir; yeni öğün eklenemez.
    var MEAL_NAMES = ["Kahvaltı", "Öğle Yemeği", "Akşam Yemeği"];
    var SNACK_NAME = "Ara Öğün";
    var MEAL_COUNT_DEFAULT = MEAL_NAMES.length;
    var MEAL_COUNT_MAX = 6;
    var SNACK_COUNT_DEFAULT = 1;
    var SNACK_COUNT_MAX = 6;
    var TEMPLATE_MAX = 20;
    var TEMPLATE_NAME_MAX = 60;

    var SPEC = {
        profile: { age: [10, 120], height: [100, 250], startWeight: [30, 400], targetWeight: [30, 400] },
        goals: {
            months: [1, 60],
            calories: [800, 6000],
            waterLiters: [0.5, 10],
        },
        weight: [30, 400],
        mealCalories: [0, 10000],
        foodAmount: [0, 100000],
        waterMl: [0, 10000],
        coffeeSpoons: [0, 50],
        milkMl: [0, 5000],
        // 1-10 puan aralığı: day.sweet (tatlı isteği) ve day.hunger (açlık hissi) için geçerlidir. Gram değil, sübjektif puandır.
        score: [1, 10],
    };

    // Kahve ve süt kalorisi, girilen miktardan otomatik hesaplanır.
    // Not: "tatlı kaşığı" bir kahve ölçüsüdür (coffeeSpoons); "tatlı isteği" (day.sweet) ve şeker gramı (sugar) ile ilgisi yoktur.
    // 1 tatlı kaşığı = 2,5 g Nescafé Gold (123 kcal / 100 g); laktozsuz süt ortalama 44 kcal / 100 ml.
    var DRINK_KCAL = { coffeeSpoonGrams: 2.5, coffeePer100g: 123, milkPer100ml: 44 };
    // 1 bardak = 3 tatlı kaşığı kahve + 300 ml süt; küçük bardak = bardağın üçte biri (1 kaşık + 100 ml).
    var CUP = { spoons: 3, milkMl: 300 };
    // Sütün makroları, kalorisini de veren veritabanı ürününden (Laktozsuz süt) alınır. Kahvenin makrosu (1 kaşıkta yaklaşık 3 kcal) hesaba katılmaz.
    var MILK_PRODUCT_ID = "f169";

    var GENDERS = ["Erkek", "Kadın", "Belirtmek istemiyorum"];
    // Aktivite seviyesi anahtarları ve günlük enerji harcaması katsayıları (bazal metabolizma çarpanı).
    var ACTIVITY_LEVELS = {
        sedentary: 1.2,
        light: 1.375,
        moderate: 1.55,
        active: 1.725,
        "very-active": 1.9,
    };
    // Hedef türü ve günlük kalori hedefinin kaynağı (otomatik hesap ya da kullanıcının elle girdiği değer).
    var GOAL_MODES = ["lose", "maintain", "gain"];
    var CALORIE_SOURCES = ["auto", "manual"];
    var WATER_SOURCES = ["auto", "manual"];
    // Otomatik su hedefi: kilo başına 35 ml, 0,25 L'ye yuvarlanır.
    var WATER_ML_PER_KG = 35;
    var KCAL_PER_KG = 7700;
    // Kilo alma tahmininde ve önerisinde haftalık üst sınır (kg); koruma hedefinde kalori hedefi için kabul edilen sapma oranı.
    var MAX_GAIN_KG_PER_WEEK = 0.5;
    // Kilo verme tahmini, BKİ bu değerin altına inecek kadar ilerlemez; kilosu zaten bunun altındaysa tahmin gösterilmez.
    var MIN_BMI = 18.5;
    var CALORIE_TOLERANCE = 0.1;
    var DAYS_PER_MONTH = 30.4375;
    var NAME_MAX = 40;
    var THEMES = ["light", "dark", "pink", "purple", "blue"];
    var START_PAGES = ["overview", "daily", "weight", "reports", "settings"];

    /* ----------------------------------------------------------------------
       Yardımcı fonksiyonlar (tarih, biçimlendirme)
    ---------------------------------------------------------------------- */
    var Util = {};

    function pad(n) {
        return n < 10 ? "0" + n : String(n);
    }

    Util.toDateString = function (d) {
        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    };
    Util.parseDate = function (s) {
        var p = s.split("-");
        return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12, 0, 0);
    };
    Util.isDateString = function (s) {
        if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) {
            return false;
        }
        return Util.toDateString(Util.parseDate(s)) === s;
    };
    Util.today = function () {
        return Util.toDateString(new Date());
    };
    Util.addDays = function (s, n) {
        var d = Util.parseDate(s);
        d.setDate(d.getDate() + n);
        return Util.toDateString(d);
    };
    Util.addMonths = function (s, n) {
        var d = Util.parseDate(s);
        var day = d.getDate();
        d.setDate(1);
        d.setMonth(d.getMonth() + n);
        var last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
        d.setDate(Math.min(day, last));
        return Util.toDateString(d);
    };
    Util.diffDays = function (a, b) {
        return Math.round((Util.parseDate(b).getTime() - Util.parseDate(a).getTime()) / 86400000);
    };
    // Verilen günün içinde bulunduğu haftanın Pazartesi'sini döndürür (ISO hafta başlangıcı).
    Util.startOfWeek = function (s) {
        var dow = (Util.parseDate(s).getDay() + 6) % 7; // Pazartesi=0 ... Pazar=6
        return Util.addDays(s, -dow);
    };
    Util.dayIndex = function (s) {
        return Util.diffDays("2000-01-01", s);
    };

    Util.formatNumber = function (v, digits) {
        if (v === null || v === undefined || isNaN(v)) {
            return "—";
        }
        var max = digits === undefined ? 1 : digits;
        return Number(v).toLocaleString("tr-TR", { minimumFractionDigits: 0, maximumFractionDigits: max });
    };
    Util.formatFixed = function (v, digits) {
        if (v === null || v === undefined || isNaN(v)) {
            return "—";
        }
        return Number(v).toLocaleString("tr-TR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    };
    Util.formatSigned = function (v, digits, unit) {
        if (v === null || v === undefined || isNaN(v)) {
            return "—";
        }
        var f = Math.pow(10, digits);
        var n = Math.round(v * f) / f;
        var sign = n > 0 ? "+" : n < 0 ? "−" : "";
        return sign + Util.formatNumber(Math.abs(n), digits) + (unit ? " " + unit : "");
    };
    Util.formatDate = function (s, style) {
        var d = Util.parseDate(s);
        var opts = { day: "numeric", month: "long", year: "numeric" };
        if (style === "short") {
            opts = { day: "numeric", month: "short", year: "numeric" };
        }
        if (style === "day") {
            opts = { day: "numeric", month: "short" };
        }
        if (style === "full") {
            opts = { weekday: "long", day: "numeric", month: "long", year: "numeric" };
        }
        return d.toLocaleDateString("tr-TR", opts);
    };
    Util.formatTime = function (iso) {
        var d = new Date(iso);
        return isNaN(d.getTime()) ? "" : pad(d.getHours()) + ":" + pad(d.getMinutes());
    };
    // Ürün adlarını büyük/küçük harf farkı olmadan karşılaştırmak için anahtar.
    Util.nameKey = function (name) {
        return String(name || "")
            .trim()
            .toLocaleLowerCase("tr");
    };
    Util.newId = function () {
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    };
    Util.average = function (list) {
        if (!list.length) {
            return null;
        }
        var sum = 0;
        list.forEach(function (v) {
            sum += v;
        });
        return sum / list.length;
    };
    // HTML'e yazılacak metinlerdeki özel karakterleri kaçırır; app.js ve charts.js ortak kullanır.
    Util.esc = function (v) {
        return String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    };

    /* ----------------------------------------------------------------------
       Varsayılan veri
    ---------------------------------------------------------------------- */
    function defaults() {
        return {
            version: DATA_VERSION,
            createdAt: new Date().toISOString(),
            profile: {
                name: "",
                surname: "",
                // Kişisel bilgiler ve hedefler gömülü gelmez; kullanıcı Ayarlar'dan girene kadar boştur.
                age: null,
                gender: null,
                activity: null,
                height: null,
                startWeight: null,
                targetWeight: null,
            },
            // calories yalnızca manuel kaynakta saklanır; otomatik hedef her seferinde hesaplanır.
            // startDate: hedef süre (months) bu tarihten başlar sayılır; bitiş = startDate + months (bkz. Calc.goalDuration).
            goals: { mode: null, calorieSource: "auto", months: null, calories: null, waterSource: "auto", waterLiters: null, startDate: null },
            settings: { theme: "light", startPage: "overview", installHintSeen: false },
            weights: [],
            templates: [],
            days: {},
        };
    }

    /* ----------------------------------------------------------------------
       Doğrulama / temizleme
    ---------------------------------------------------------------------- */
    function isObj(v) {
        return v !== null && typeof v === "object" && !Array.isArray(v);
    }
    function isTime(v) {
        return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
    }
    function str(v, max) {
        return typeof v === "string" ? v.slice(0, max) : "";
    }

    // Boş değer -> null. Geçerli sayı -> sayı. Aksi halde undefined (hata).
    function numOrNull(v, range) {
        if (v === null || v === undefined || v === "") {
            return null;
        }
        if (typeof v !== "number" || !isFinite(v)) {
            return undefined;
        }
        if (v < range[0] || v > range[1]) {
            return undefined;
        }
        return v;
    }

    // Veritabanından seçilen yemeğin bağlantısı: { product, amount, unit }. Ürün ve miktar geçerli değilse null.
    // Birim kayıtta saklanır; eski kayıtlarda yoksa veritabanındaki üründen alınır.
    function dbProduct(id) {
        var db = global.DiyetistanFoodDb || [];
        return db.filter(function (p) {
            return p.id === id;
        })[0];
    }
    function foodRef(item) {
        var amount = numOrNull(item.amount, SPEC.foodAmount);
        if (typeof item.product === "string" && item.product && typeof amount === "number" && amount > 0) {
            var unit = str(item.unit, 20).trim();
            var match = dbProduct(item.product);
            if (!unit) {
                unit = match ? match.unit : "";
            }
            return { product: item.product.slice(0, 40), amount: amount, unit: unit, dbName: match ? match.name : "" };
        }
        return null;
    }
    // Eski kayıtlarda (birim alanı olmayanlarda) miktar yemek adının sonuna da yazılmıştı: "Beyaz peynir (150 g)".
    // Sondaki parantez, miktar alanıyla aynı sayıyı ve ürünün birimini taşıyorsa addan ayıklanır; miktar yalnızca
    // alanda tutulur. Birimi olan yeni kayıtlara dokunulmaz ("Kola (330 ml)" gibi ürün adları bozulmaz).
    function stripAmountSuffix(name, ref, item) {
        if (str(item.unit, 20).trim()) {
            return { name: name, unit: ref.unit };
        }
        var m = /\s*\((\d+(?:[.,]\d+)?)\s+([^()]+)\)\s*$/.exec(name);
        if (m && Number(m[1].replace(",", ".")) === ref.amount && m[2].trim() === ref.unit) {
            return { name: name.slice(0, m.index).trim(), unit: ref.unit };
        }
        return { name: name, unit: ref.unit };
    }
    // Yemeğin görünen adı: miktar varsa addan ayrı alandan eklenir. Örn. "Beyaz peynir (150 g)".
    function foodLabel(food) {
        if (food.product && food.amount > 0 && food.unit) {
            return food.name + " (" + String(food.amount).replace(".", ",") + " " + food.unit + ")";
        }
        return food.name;
    }

    // Öğünün yemek listesi: [{ name, calories, product?, amount?, unit? }]. Eski kayıtlarda yalnızca satır satır "text" ve öğün
    // seviyesinde "calories" vardır; bu durumda öğün kalorisi ilk yemeğe taşınır.
    function cleanFoods(m, i, errors, label, noun) {
        noun = noun || "öğün";
        var foods = [];
        if (Array.isArray(m.foods)) {
            m.foods.forEach(function (f) {
                var item = isObj(f) ? f : {};
                var kcal = numOrNull(item.calories, SPEC.mealCalories);
                if (kcal === undefined) {
                    errors.push(label + ": " + (i + 1) + ". " + noun + " yemek kalorisi geçersiz.");
                    kcal = null;
                }
                var food = { name: str(item.name, 200).trim(), calories: kcal };
                var ref = foodRef(item);
                if (ref) {
                    var split = stripAmountSuffix(food.name, ref, item);
                    food.name = ref.dbName || split.name;
                    food.product = ref.product;
                    food.amount = ref.amount;
                    food.unit = split.unit;
                }
                foods.push(food);
            });
            return foods;
        }
        str(m.text, 1000)
            .split("\n")
            .forEach(function (line) {
                if (line.trim()) {
                    foods.push({ name: line.trim(), calories: null });
                }
            });
        var legacy = numOrNull(m.calories, SPEC.mealCalories);
        if (legacy === undefined) {
            errors.push(label + ": " + (i + 1) + ". " + noun + " kalorisi geçersiz.");
            legacy = null;
        }
        if (legacy !== null) {
            if (foods.length) {
                foods[0].calories = legacy;
            } else {
                foods.push({ name: "", calories: legacy });
            }
        }
        return foods;
    }

    // Öğün (veya ara öğün) listesini temizler. count: ayardaki sayı; bu sayının ötesinde yemek girilmiş
    // kayıtlar en çok max kadar korunur. noun: hata iletisindeki ad ("öğün" veya "ara öğün").
    function cleanMealList(rawList, count, max, errors, label, noun) {
        var list = Array.isArray(rawList) ? rawList : [];
        var out = [];
        var total = Math.min(max, Math.max(count, list.length));
        for (var i = 0; i < total; i++) {
            var m = isObj(list[i]) ? list[i] : {};
            var foods = cleanFoods(m, i, errors, label, noun);
            // Öğün kalorisi, yemeklerin kcal toplamıdır; yemek kcal'i girilmemişse null kalır.
            var cal = null;
            foods.forEach(function (f) {
                if (f.calories !== null) {
                    cal = (cal || 0) + f.calories;
                }
            });
            out.push({
                calories: cal,
                foods: foods,
            });
        }
        while (out.length > count && !Calc.mealHasData(out[out.length - 1])) {
            out.pop();
        }
        return out;
    }

    // Sabit öğün sayısı (3 ana öğün, 1 ara öğün) ötesinde yemek girilmiş eski kayıtlar korunur;
    // yalnızca sondaki boş fazla öğünler atılır.
    function cleanDay(raw, errors, label) {
        if (!isObj(raw)) {
            errors.push(label + ": geçersiz gün kaydı.");
            return null;
        }
        var day = {
            meals: [],
            snacks: [],
            waterMl: 0,
            coffeeSpoons: 0,
            milkMl: 0,
            // sweet: "tatlı isteği" puanı (1-10, sübjektif). Şeker gramı (sugar) ile İLİŞKİSİZ; sugar kayıtta tutulmaz, ürün ve miktardan hesaplanır.
            sweet: null,
            hunger: null,
            savedAt: str(raw.savedAt, 40),
        };
        day.meals = cleanMealList(raw.meals, MEAL_COUNT_DEFAULT, MEAL_COUNT_MAX, errors, label, "öğün");
        day.snacks = cleanMealList(raw.snacks, SNACK_COUNT_DEFAULT, SNACK_COUNT_MAX, errors, label, "ara öğün");
        var water = numOrNull(raw.waterMl, SPEC.waterMl);
        if (water === undefined) {
            errors.push(label + ": su miktarı geçersiz.");
            water = 0;
        }
        day.waterMl = water || 0;
        var coffee = numOrNull(raw.coffeeSpoons, SPEC.coffeeSpoons);
        if (coffee === undefined) {
            errors.push(label + ": kahve miktarı geçersiz.");
            coffee = 0;
        }
        day.coffeeSpoons = coffee || 0;
        var milk = numOrNull(raw.milkMl, SPEC.milkMl);
        if (milk === undefined) {
            errors.push(label + ": süt miktarı geçersiz.");
            milk = 0;
        }
        day.milkMl = milk || 0;
        ["sweet", "hunger"].forEach(function (k) {
            var s = numOrNull(raw[k], SPEC.score);
            if (s === undefined || (s !== null && Math.floor(s) !== s)) {
                errors.push(label + ": " + k + " puanı geçersiz.");
                s = null;
            }
            day[k] = s;
        });
        return day;
    }

    function cleanList(rawList, kind, errors) {
        var out = [];
        var seen = {};
        if (rawList === undefined) {
            return out;
        }
        if (!Array.isArray(rawList)) {
            errors.push(kind + ": liste biçimi geçersiz.");
            return out;
        }
        rawList.forEach(function (r, i) {
            var label = kind + " #" + (i + 1);
            if (!isObj(r) || !Util.isDateString(r.date)) {
                errors.push(label + ": tarih geçersiz.");
                return;
            }
            if (seen[r.date]) {
                errors.push(label + ": aynı tarih birden fazla kez var.");
                return;
            }
            var rec = { id: typeof r.id === "string" && r.id ? r.id.slice(0, 40) : Util.newId(), date: r.date };
            if (kind === "Kilo") {
                var w = numOrNull(r.weight, SPEC.weight);
                if (w === null || w === undefined) {
                    errors.push(label + ": kilo geçersiz.");
                    return;
                }
                rec.weight = w;
                rec.note = str(r.note, 500);
                if (r.locked === true) {
                    rec.locked = true;
                }
            }
            seen[r.date] = true;
            out.push(rec);
        });
        out.sort(function (a, b) {
            return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
        });
        return out;
    }

    function sortProducts(list) {
        list.sort(function (a, b) {
            return a.name.localeCompare(b.name, "tr");
        });
    }

    // Şablonun yemek listesi: [{ name, calories }]. Adı da kalorisi de boş olan satırlar atılır.
    function cleanTemplateFoods(rawFoods, errors, label) {
        var foods = [];
        if (!Array.isArray(rawFoods)) {
            errors.push(label + ": yemek listesi geçersiz.");
            return foods;
        }
        rawFoods.forEach(function (f) {
            var item = isObj(f) ? f : {};
            var kcal = numOrNull(item.calories, SPEC.mealCalories);
            if (kcal === undefined) {
                errors.push(label + ": yemek kalorisi geçersiz.");
                kcal = null;
            }
            var name = str(item.name, 200).trim();
            if (name || kcal !== null) {
                var food = { name: name, calories: kcal };
                var ref = foodRef(item);
                if (ref) {
                    var split = stripAmountSuffix(food.name, ref, item);
                    food.name = ref.dbName || split.name;
                    food.product = ref.product;
                    food.amount = ref.amount;
                    food.unit = split.unit;
                }
                foods.push(food);
            }
        });
        return foods;
    }

    // Öğün şablonları: [{ id, name, foods }]. Ad büyük/küçük harf fark etmeksizin benzersizdir, en fazla TEMPLATE_MAX adet.
    function cleanTemplates(rawList, errors) {
        var out = [];
        var seen = {};
        if (rawList === undefined) {
            return out;
        }
        if (!Array.isArray(rawList)) {
            errors.push("Şablon: liste biçimi geçersiz.");
            return out;
        }
        rawList.forEach(function (r, i) {
            var label = "Şablon #" + (i + 1);
            var name = isObj(r) ? str(r.name, TEMPLATE_NAME_MAX).trim() : "";
            if (!name) {
                errors.push(label + ": ad boş.");
                return;
            }
            var key = Util.nameKey(name);
            if (seen[key]) {
                errors.push(label + ": aynı isimde birden fazla şablon var.");
                return;
            }
            var foods = cleanTemplateFoods(r.foods, errors, label);
            if (!foods.length) {
                errors.push(label + ": yemek listesi boş.");
                return;
            }
            if (out.length >= TEMPLATE_MAX) {
                errors.push("Şablon: en fazla " + TEMPLATE_MAX + " şablon saklanabilir.");
                return;
            }
            seen[key] = true;
            out.push({ id: typeof r.id === "string" && r.id ? r.id.slice(0, 40) : Util.newId(), name: name, foods: foods });
        });
        sortProducts(out);
        return out;
    }

    // Sürüm 1 gün kaydında ana öğünler eklenme sırasıyla tutuluyordu: 1. öğün = kahvaltı, 2. öğün = akşam yemeği,
    // 3. öğün (varsa) = öğle yemeği. Sürüm 2'nin sabit sırası Kahvaltı, Öğle Yemeği, Akşam Yemeği olduğundan
    // [0, 1, 2] -> [0, 2, 1] yapılır; 4. ve sonraki öğünler yerinde kalır. Ara öğünlere dokunulmaz.
    function migrateDayV1(rawDay) {
        if (!isObj(rawDay) || !Array.isArray(rawDay.meals)) {
            return rawDay;
        }
        var old = rawDay.meals;
        var copy = {};
        Object.keys(rawDay).forEach(function (k) {
            copy[k] = rawDay[k];
        });
        copy.meals = [old[0], old[2], old[1]].concat(old.slice(3));
        return copy;
    }
    function needsMigration(raw) {
        return !(isObj(raw) && typeof raw.version === "number" && raw.version >= DATA_VERSION);
    }

    function sanitize(raw) {
        var errors = [];
        var d = defaults();
        if (!isObj(raw)) {
            return { data: d, errors: ["Veri nesnesi bulunamadı."] };
        }
        if (typeof raw.version === "number" && raw.version > DATA_VERSION) {
            errors.push("Veri daha yeni bir uygulama sürümüne ait.");
        }
        if (typeof raw.createdAt === "string") {
            d.createdAt = raw.createdAt.slice(0, 40);
        }

        var migrate = needsMigration(raw);
        if (raw.profile !== undefined) {
            if (!isObj(raw.profile)) {
                errors.push("Profil bölümü geçersiz.");
            } else {
                Object.keys(SPEC.profile).forEach(function (k) {
                    var n = numOrNull(raw.profile[k], SPEC.profile[k]);
                    if (n === undefined || (n === null && raw.profile[k] !== undefined && raw.profile[k] !== null)) {
                        errors.push('Profil: "' + k + '" geçersiz.');
                    } else if (n !== null) {
                        d.profile[k] = n;
                    }
                });
                if (raw.profile.gender !== undefined && raw.profile.gender !== null) {
                    if (GENDERS.indexOf(raw.profile.gender) < 0) {
                        errors.push("Profil: cinsiyet geçersiz.");
                    } else {
                        d.profile.gender = raw.profile.gender;
                    }
                }
                // Eski yedeklerde "name" ve "activity" yoktur; varsayılanlar kalır.
                if (raw.profile.name !== undefined) {
                    if (typeof raw.profile.name !== "string") {
                        errors.push("Profil: ad geçersiz.");
                    } else {
                        d.profile.name = str(raw.profile.name, NAME_MAX).trim();
                    }
                }
                if (raw.profile.surname !== undefined) {
                    if (typeof raw.profile.surname !== "string") {
                        errors.push("Profil: soyad geçersiz.");
                    } else {
                        d.profile.surname = str(raw.profile.surname, NAME_MAX).trim();
                    }
                }
                if (raw.profile.activity !== undefined && raw.profile.activity !== null) {
                    if (!Object.prototype.hasOwnProperty.call(ACTIVITY_LEVELS, raw.profile.activity)) {
                        errors.push("Profil: aktivite seviyesi geçersiz.");
                    } else {
                        d.profile.activity = raw.profile.activity;
                    }
                }
            }
        }
        if (raw.goals !== undefined) {
            if (!isObj(raw.goals)) {
                errors.push("Hedefler bölümü geçersiz.");
            } else {
                Object.keys(SPEC.goals).forEach(function (k) {
                    var n = numOrNull(raw.goals[k], SPEC.goals[k]);
                    if (n === undefined || (n === null && raw.goals[k] !== undefined && raw.goals[k] !== null)) {
                        errors.push('Hedefler: "' + k + '" geçersiz.');
                    } else if (n !== null) {
                        d.goals[k] = n;
                    }
                });
                if (raw.goals.mode !== undefined && raw.goals.mode !== null) {
                    if (GOAL_MODES.indexOf(raw.goals.mode) < 0) {
                        errors.push('Hedefler: "mode" geçersiz.');
                    } else {
                        d.goals.mode = raw.goals.mode;
                    }
                } else if (raw.goals.mode === undefined && typeof d.goals.calories === "number") {
                    // Eski kayıtlar yalnızca kilo vermeye yönelikti ve kalori hedefi elle girilmişti; aynen korunur.
                    d.goals.mode = "lose";
                    d.goals.calorieSource = "manual";
                }
                if (raw.goals.calorieSource !== undefined) {
                    if (CALORIE_SOURCES.indexOf(raw.goals.calorieSource) < 0) {
                        errors.push('Hedefler: "calorieSource" geçersiz.');
                    } else {
                        d.goals.calorieSource = raw.goals.calorieSource;
                    }
                }
                if (raw.goals.waterSource !== undefined) {
                    if (WATER_SOURCES.indexOf(raw.goals.waterSource) < 0) {
                        errors.push('Hedefler: "waterSource" geçersiz.');
                    } else {
                        d.goals.waterSource = raw.goals.waterSource;
                    }
                } else if (typeof d.goals.waterLiters === "number") {
                    // Eski kayıtlarda su hedefi elle girilmişti; aynen korunur.
                    d.goals.waterSource = "manual";
                }
                // Biçim doğru değilse ya da hiç yoksa aşağıda bugüne tamamlanır (geçersiz diye hata sayılmaz).
                if (raw.goals.startDate !== undefined && Util.isDateString(raw.goals.startDate)) {
                    d.goals.startDate = raw.goals.startDate;
                }
            }
        }
        // startDate olmayan (eski) ya da geçersiz biçimli veride ilk yüklemede bugünün tarihi yazılır.
        // Calc.goalDuration bugünü asOf olarak aldığında bu, eski sabit-ay formülüyle birebir aynı günlük kaloriyi üretir
        // (geçmiş günlerin hedefi migrasyondan etkilenmez; bkz. güncel oturumdaki Calc.dailyCalorieGoal).
        if (!Util.isDateString(d.goals.startDate)) {
            d.goals.startDate = Util.today();
        }
        if (d.goals.mode === "maintain" && d.profile.targetWeight === null && d.profile.startWeight !== null) {
            d.profile.targetWeight = d.profile.startWeight;
        }
        if (d.profile.targetWeight !== null && d.profile.startWeight !== null) {
            if (d.goals.mode === "lose" && d.profile.targetWeight >= d.profile.startWeight) {
                errors.push("Zayıflama hedefinde hedef kilo başlangıç kilosundan düşük olmalı.");
            } else if (d.goals.mode === "gain" && d.profile.targetWeight <= d.profile.startWeight) {
                errors.push("Kilo alma hedefinde hedef kilo başlangıç kilosundan yüksek olmalı.");
            }
        }
        // Eski yedeklerde "settings" yoktur; varsayılanlar kalır. Eski "mealCount" ve "snackCount" alanları yok sayılır.
        if (raw.settings !== undefined && !isObj(raw.settings)) {
            errors.push("Ayarlar bölümü geçersiz.");
        }

        // Eski yedeklerde "theme" yoktur; açık tema kalır.
        if (isObj(raw.settings) && raw.settings.theme !== undefined) {
            if (THEMES.indexOf(raw.settings.theme) < 0) {
                errors.push('Ayarlar: "theme" geçersiz.');
            } else {
                d.settings.theme = raw.settings.theme;
            }
        }

        if (isObj(raw.settings) && raw.settings.installHintSeen === true) {
            d.settings.installHintSeen = true;
        }
        // Eski yedeklerde "startPage" yoktur; Genel Bakış kalır.
        if (isObj(raw.settings) && raw.settings.startPage !== undefined) {
            if (START_PAGES.indexOf(raw.settings.startPage) < 0) {
                errors.push('Ayarlar: "startPage" geçersiz.');
            } else {
                d.settings.startPage = raw.settings.startPage;
            }
        }

        d.weights = cleanList(raw.weights, "Kilo", errors);
        d.templates = cleanTemplates(raw.templates, errors);

        if (raw.days !== undefined) {
            if (!isObj(raw.days)) {
                errors.push("Günlük kayıtlar geçersiz.");
            } else {
                Object.keys(raw.days).forEach(function (k) {
                    if (!Util.isDateString(k)) {
                        errors.push("Günlük kayıt tarihi geçersiz: " + k);
                        return;
                    }
                    var day = cleanDay(migrate ? migrateDayV1(raw.days[k]) : raw.days[k], errors, k);
                    if (day) {
                        d.days[k] = day;
                    }
                });
            }
        }
        return { data: d, errors: errors };
    }

    /* ----------------------------------------------------------------------
       Hesaplamalar (arayüzden bağımsız)
    ---------------------------------------------------------------------- */
    var Calc = {};

    Calc.foodLabel = foodLabel;
    // Öğünün yemek adları (miktarlarıyla), satır satır. Miktar ve birim yemeğin kendi alanlarından okunur.
    Calc.mealText = function (m) {
        return m.foods.map(foodLabel).filter(Boolean).join("\n");
    };
    Calc.mealHasData = function (m) {
        return !!(Calc.mealText(m).trim() || m.calories !== null);
    };
    Calc.dayHasData = function (day) {
        if (!day) {
            return false;
        }
        if (day.waterMl > 0 || day.coffeeSpoons > 0 || day.milkMl > 0 || day.sweet !== null || day.hunger !== null) {
            return true;
        }
        return day.meals.some(Calc.mealHasData) || day.snacks.some(Calc.mealHasData);
    };
    // Seri (streak): bir gün öğün, ara öğün, su, kahve ya da kilo girilmişse sayılır (kilo ayrı "weights" listesindedir).
    // Tatlı isteği / açlık puanı, süt ve Ayarlar'daki bilgiler sayılmaz (Calc.dayHasData'dan bilerek ayrıdır).
    Calc.streakDay = function (day) {
        if (!day) {
            return false;
        }
        if (day.waterMl > 0 || day.coffeeSpoons > 0) {
            return true;
        }
        return day.meals.some(Calc.mealHasData) || day.snacks.some(Calc.mealHasData);
    };
    // Bugün henüz kayıt yoksa seri bozulmaz (dünden geriye sayılır). Bugünden sonraki tarihler yok sayılır.
    // Dönüş: { current, longest, total, todayDone, week: [{ date, label, done }] } (week: bugün dahil son 7 gün).
    Calc.streak = function (days, today, weights) {
        var set = {};
        var keys = [];
        function mark(k) {
            if (Util.isDateString(k) && k <= today && !set[k]) {
                set[k] = true;
                keys.push(k);
            }
        }
        Object.keys(days || {}).forEach(function (k) {
            if (Calc.streakDay(days[k])) {
                mark(k);
            }
        });
        (weights || []).forEach(function (w) {
            if (w && typeof w.weight === "number" && w.weight > 0) {
                mark(w.date);
            }
        });
        keys.sort();
        var longest = 0;
        var run = 0;
        keys.forEach(function (k, i) {
            run = i > 0 && Util.addDays(keys[i - 1], 1) === k ? run + 1 : 1;
            longest = Math.max(longest, run);
        });
        var cur = 0;
        var d = set[today] ? today : Util.addDays(today, -1);
        while (set[d]) {
            cur++;
            d = Util.addDays(d, -1);
        }
        var labels = ["Pz", "Pt", "Sa", "Ça", "Pe", "Cu", "Ct"];
        var week = [];
        for (var i = 6; i >= 0; i--) {
            var wd = Util.addDays(today, -i);
            week.push({ date: wd, label: labels[Util.parseDate(wd).getDay()], done: !!set[wd] });
        }
        return { current: cur, longest: longest, total: keys.length, todayDone: !!set[today], week: week };
    };
    // Sabit öğün adları: Kahvaltı, Öğle Yemeği, Akşam Yemeği ve Ara Öğün. Eski kayıtlardan gelen fazla öğünler "Ek" adıyla görünür.
    Calc.mealName = function (index) {
        return index < MEAL_NAMES.length ? MEAL_NAMES[index] : "Ek Öğün " + (index - MEAL_NAMES.length + 1);
    };
    Calc.snackName = function (index) {
        return index === 0 ? SNACK_NAME : "Ek Ara Öğün " + index;
    };
    Calc.emptyDay = function () {
        var meals = [];
        for (var i = 0; i < MEAL_COUNT_DEFAULT; i++) {
            meals.push({ calories: null, foods: [] });
        }
        var snacks = [];
        for (var j = 0; j < SNACK_COUNT_DEFAULT; j++) {
            snacks.push({ calories: null, foods: [] });
        }
        return { meals: meals, snacks: snacks, waterMl: 0, coffeeSpoons: 0, milkMl: 0, sweet: null, hunger: null, savedAt: "" };
    };
    // Günlük ekranda gösterilecek öğün sayısı: 3 sabit ana öğün; eski kayıtta daha fazla öğünde yemek girilmişse son dolu öğüne kadar.
    Calc.visibleMealCount = function (data, day) {
        var count = MEAL_COUNT_DEFAULT;
        for (var i = day.meals.length - 1; i >= count; i--) {
            if (Calc.mealHasData(day.meals[i])) {
                return i + 1;
            }
        }
        return count;
    };
    // Günlük ekranda gösterilecek ara öğün sayısı: 1 sabit ara öğün; eski kayıtta daha fazla ara öğünde yemek girilmişse son dolu ara öğüne kadar.
    Calc.visibleSnackCount = function (data, day) {
        var count = SNACK_COUNT_DEFAULT;
        for (var i = day.snacks.length - 1; i >= count; i--) {
            if (Calc.mealHasData(day.snacks[i])) {
                return i + 1;
            }
        }
        return count;
    };
    // Kahve ve süt kalorisi (kcal): girilen miktardan hesaplanır, her kalem tam sayıya yuvarlanır.
    Calc.drinkCalories = function (day) {
        var coffee = Math.round(((day.coffeeSpoons * DRINK_KCAL.coffeeSpoonGrams) / 100) * DRINK_KCAL.coffeePer100g);
        var milk = Math.round((day.milkMl / 100) * DRINK_KCAL.milkPer100ml);
        return { coffee: coffee, milk: milk, total: coffee + milk };
    };
    // Kahve ve süt miktarının ortalamasından bardak sayısı: { large: bardak, small: küçük bardak (0-2) }.
    Calc.coffeeCups = function (day) {
        var thirds = Math.round((day.coffeeSpoons / CUP.spoons + day.milkMl / CUP.milkMl) * 1.5);
        return { large: Math.floor(thirds / 3), small: thirds % 3 };
    };
    // Öğünlerin, ara öğünlerin ve kahve ile süt kalorisinin toplamı. Hiçbiri girilmemişse null.
    Calc.dayTotals = function (day) {
        var cal = 0,
            hasCal = false,
            logged = 0;
        day.meals.forEach(function (m) {
            if (m.calories !== null) {
                cal += m.calories;
                hasCal = true;
            }
            if (Calc.mealHasData(m)) {
                logged++;
            }
        });
        var snacksLogged = 0;
        day.snacks.forEach(function (m) {
            if (m.calories !== null) {
                cal += m.calories;
                hasCal = true;
            }
            if (Calc.mealHasData(m)) {
                snacksLogged++;
            }
        });
        var drinks = Calc.drinkCalories(day).total;
        if (drinks > 0) {
            cal += drinks;
            hasCal = true;
        }
        return { calories: hasCal ? cal : null, mealsLogged: logged, snacksLogged: snacksLogged };
    };

    // Makro değerleri (g) kayıtta saklanmaz; veritabanındaki ürün ve girilen miktar üzerinden her seferinde hesaplanır.
    // Ürünün baz değerleri (amount miktarı için) girilen miktara göre ölçeklenir. Makrosu olmayan ürün için null.
    // sugar (şeker), carbs (karbonhidrat) içindeki bir alt değerdir; toplama ayrıca eklenmez, yalnızca ayrıca raporlanır.
    // sugar gram cinsindendir; day.sweet (tatlı isteği puanı) ile hiçbir bağı yoktur, birbirine katılmamalıdır (puan ≠ gram).
    function productMacros(p, qty) {
        if (
            !p ||
            !(p.amount > 0) ||
            !(qty >= 0) ||
            typeof p.protein !== "number" ||
            typeof p.carbs !== "number" ||
            typeof p.fat !== "number"
        ) {
            return null;
        }
        var k = qty / p.amount;
        return {
            protein: p.protein * k,
            carbs: p.carbs * k,
            fat: p.fat * k,
            sugar: typeof p.sugar === "number" ? p.sugar * k : 0,
        };
    }
    // Yemeğin makroları: yalnızca veritabanından seçilmiş (ürüne bağlı) yemeklerde hesaplanır, elle yazılan yemekte null.
    Calc.foodMacros = function (food) {
        return food && food.product ? productMacros(dbProduct(food.product), food.amount) : null;
    };
    function emptyMacros() {
        return { protein: 0, carbs: 0, fat: 0, sugar: 0, counted: 0, missing: 0, has: false };
    }
    function addMacros(sum, m) {
        sum.protein += m.protein;
        sum.carbs += m.carbs;
        sum.fat += m.fat;
        sum.sugar += m.sugar;
    }
    // Öğünün makro toplamı. counted: makrosu hesaplanan yemek sayısı; missing: girilmiş ama makrosu hesaplanamayan yemek sayısı.
    Calc.mealMacros = function (meal) {
        var sum = emptyMacros();
        meal.foods.forEach(function (f) {
            var m = Calc.foodMacros(f);
            if (m) {
                addMacros(sum, m);
                sum.counted++;
            } else if (f.name.trim() || f.calories !== null) {
                sum.missing++;
            }
        });
        sum.has = sum.counted > 0;
        return sum;
    };
    // Günün makro toplamı: öğünler, ara öğünler ve süt. Elle yazılan yemekler hesaba katılmaz (missing olarak sayılır).
    Calc.dayMacros = function (day) {
        var sum = emptyMacros();
        day.meals.concat(day.snacks).forEach(function (meal) {
            var m = Calc.mealMacros(meal);
            addMacros(sum, m);
            sum.counted += m.counted;
            sum.missing += m.missing;
        });
        // Makro verisi, en az bir veritabanı yemeği girilmiş günde vardır; yalnızca süt girilmiş gün eksik kayıt sayılır.
        var foodCounted = sum.counted;
        var milk = day.milkMl > 0 ? productMacros(dbProduct(MILK_PRODUCT_ID), day.milkMl) : null;
        if (milk) {
            addMacros(sum, milk);
            sum.counted++;
        }
        sum.has = foodCounted > 0;
        return sum;
    };
    // upTo (YYYY-AA-GG) verilirse o tarihe kadarki (o gün dahil) en son kilo kaydı; verilmezse genel en son kayıt.
    Calc.latestWeight = function (data, upTo) {
        for (var i = data.weights.length - 1; i >= 0; i--) {
            if (upTo === undefined || data.weights[i].date <= upTo) {
                return data.weights[i];
            }
        }
        return null;
    };
    Calc.weightsBetween = function (data, start, end) {
        return data.weights.filter(function (r) {
            return r.date >= start && r.date <= end;
        });
    };
    // weightRecord verilirse (örn. bir rapor aralığındaki son ölçüm) onun üzerinden hesaplanır;
    // verilmezse (varsayılan) genel en son kilo kaydı kullanılır.
    Calc.goalProgress = function (data, weightRecord) {
        var cur = weightRecord !== undefined ? weightRecord : Calc.latestWeight(data);
        var start = data.profile.startWeight,
            target = data.profile.targetWeight,
            mode = data.goals.mode;
        if (!cur) {
            return null;
        }
        if (mode === "maintain") {
            // Koruma hedefinde başlangıç kilosunun ±1 kg'lık aralığı hedef sayılır; dışına çıktıkça yüzde düşer.
            var off = Math.abs(cur.weight - target);
            return { percent: Math.max(0, 100 - Math.max(0, off - 1) * 25), remaining: Math.max(0, off - 1), current: cur.weight };
        }
        var pct = ((cur.weight - start) / (target - start)) * 100;
        pct = Math.max(0, Math.min(100, pct));
        var remaining = mode === "gain" ? target - cur.weight : cur.weight - target;
        return { percent: pct, remaining: Math.max(0, remaining), current: cur.weight };
    };
    // Tam kayıtlı gün: günü bitmiş (bugünden önceki) ve en az bir ana öğünü girilmiş gün. Günde kaç ana öğün yendiği serbesttir
    // (1 ya da 2 olabilir); ara öğün ve içecek zorunlu değildir. Bugün henüz bitmediği için sayılmaz, çünkü gün içinde
    // girilmiş kısmi kayıt gerçek alımı düşük gösterir. date: günün tarihi (YYYY-AA-GG).
    Calc.dayComplete = function (data, day, date) {
        return date < Util.today() && day.meals.some(Calc.mealHasData);
    };
    // Günlük kalori hedefi karşılandı mı: zayıflama → hedefte ya da altında; kilo alma → hedefte ya da üstünde;
    // koruma → hedefin ±%10 aralığında.
    Calc.calorieGoalMet = function (mode, value, goal) {
        if (mode === "gain") {
            return value >= goal;
        }
        if (mode === "maintain") {
            return value >= goal * (1 - CALORIE_TOLERANCE) && value <= goal * (1 + CALORIE_TOLERANCE);
        }
        return value <= goal;
    };
    Calc.lastRecordDate = function (data) {
        var last = "";
        if (data.weights.length) {
            last = data.weights[data.weights.length - 1].date;
        }
        Object.keys(data.days).forEach(function (k) {
            if (k > last) {
                last = k;
            }
        });
        return last;
    };
    // Belirli aralıktaki gerçek kayıtları toplar. Kaydı olmayan günler dahil edilmez.
    Calc.collect = function (data, start, end) {
        var out = {
            weights: Calc.weightsBetween(data, start, end),
            calories: [],
            // fullCalories: yalnızca tam kayıtlı günlerin kalorisi (bkz. Calc.dayComplete).
            fullCalories: [],
            water: [],
            coffee: [],
            milk: [],
            // sweet: günlük "tatlı isteği" puanları (1-10). Aşağıdaki sugar (gram) ile karıştırılmamalıdır.
            sweet: [],
            hunger: [],
            protein: [],
            carbs: [],
            fat: [],
            // sugar: günlük toplam şeker gramı (ürün ve miktardan hesaplanır). Yukarıdaki sweet (puan) ile ilgisi yoktur.
            sugar: [],
            macroMissing: 0,
            mealCount: 0,
            snackCount: 0,
            loggedDays: 0,
        };
        Object.keys(data.days)
            .filter(function (k) {
                return k >= start && k <= end;
            })
            .sort()
            .forEach(function (k) {
                var day = data.days[k];
                var t = Calc.dayTotals(day);
                if (t.calories !== null) {
                    out.calories.push({ date: k, value: t.calories });
                    if (Calc.dayComplete(data, day, k)) {
                        out.fullCalories.push({ date: k, value: t.calories });
                    }
                }
                if (day.waterMl > 0) {
                    out.water.push({ date: k, value: day.waterMl });
                }
                if (day.coffeeSpoons > 0) {
                    out.coffee.push({ date: k, value: day.coffeeSpoons });
                }
                if (day.milkMl > 0) {
                    out.milk.push({ date: k, value: day.milkMl });
                }
                // Puan (1-10) olarak toplanır; makro/şeker (gram) hesabına girmez.
                if (day.sweet !== null) {
                    out.sweet.push({ date: k, value: day.sweet });
                }
                if (day.hunger !== null) {
                    out.hunger.push({ date: k, value: day.hunger });
                }
                var mc = Calc.dayMacros(day);
                if (mc.has) {
                    out.protein.push({ date: k, value: mc.protein });
                    out.carbs.push({ date: k, value: mc.carbs });
                    out.fat.push({ date: k, value: mc.fat });
                    out.sugar.push({ date: k, value: mc.sugar });
                }
                out.macroMissing += mc.missing;
                out.mealCount += t.mealsLogged;
                out.snackCount += t.snacksLogged;
                if (Calc.dayHasData(day)) {
                    out.loggedDays++;
                }
            });
        return out;
    };
    // Bazal metabolizma: Mifflin-St Jeor; günlük harcama: bazal metabolizma × aktivite katsayısı.
    Calc.energy = function (p, weight) {
        var sexOffset = p.gender === "Erkek" ? 5 : p.gender === "Kadın" ? -161 : -78;
        var bmr = 10 * weight + 6.25 * p.height - 5 * p.age + sexOffset;
        return { bmr: bmr, tdee: bmr * ACTIVITY_LEVELS[p.activity] };
    };
    function validNum(v) {
        return typeof v === "number" && isFinite(v) && v > 0;
    }
    // Hedef türüne göre önerilen günlük kalori. p: yaş, cinsiyet, aktivite, boy, hedef kilo; g: tür ve hedef süre (ay).
    // Koruma: günlük harcama. Zayıflama: hedef süreye yayılan açık (en çok haftada 1 kg, alt kalori sınırı korunur).
    // Kilo alma: hedef süreye yayılan fazla (en çok haftada 0,5 kg). Hedef süre bugünden itibaren sayılır.
    // overrideDays (opsiyonel, 4.): verilirse gün sayısı olarak bu kullanılır (ör. Calc.goalDuration'ın effectiveDays'i);
    // verilmezse eskisi gibi g.months'tan hesaplanır (ör. Ayarlar formundaki canlı önizleme, "bugünden itibaren" varsayımıyla).
    // Dönüş: { ok, status: "ok" | "minor" | "incomplete", value, bmr, tdee, delta, capped, monthsNeeded }
    Calc.suggestCalories = function (p, g, weight, overrideDays) {
        var out = { ok: false, status: "incomplete" };
        var needsGoal = g.mode === "lose" || g.mode === "gain";
        if (
            GOAL_MODES.indexOf(g.mode) < 0 ||
            !validNum(p.age) ||
            !validNum(p.height) ||
            !validNum(weight) ||
            GENDERS.indexOf(p.gender) < 0 ||
            !Object.prototype.hasOwnProperty.call(ACTIVITY_LEVELS, p.activity) ||
            (needsGoal && (!validNum(p.targetWeight) || !validNum(g.months)))
        ) {
            return out;
        }
        if (p.age < 18) {
            out.status = "minor";
            return out;
        }
        var e = Calc.energy(p, weight);
        var days = needsGoal ? (validNum(overrideDays) ? overrideDays : Math.max(1, Math.round(g.months * DAYS_PER_MONTH))) : 1;
        var delta = 0;
        var need = 0;
        var kg = 0;
        // Kilo vermede hedef, BKİ 18,5 alt sınırının altına inmez (eski kayıtlarda alt sınırın altında hedef olabilir).
        var loseTarget = Math.max(p.targetWeight, MIN_BMI * (p.height / 100) * (p.height / 100));
        if (g.mode === "lose" && weight > loseTarget) {
            kg = weight - loseTarget;
            need = (kg * KCAL_PER_KG) / days;
            delta = -Math.min(need, 1100);
        } else if (g.mode === "gain" && weight < p.targetWeight) {
            kg = p.targetWeight - weight;
            need = (kg * KCAL_PER_KG) / days;
            delta = Math.min(need, 550);
        }
        var value = e.tdee + delta;
        if (g.mode === "lose") {
            var floor = p.gender === "Erkek" ? 1500 : p.gender === "Kadın" ? 1200 : 1350;
            value = Math.max(value, Math.min(floor, e.tdee));
        }
        value = Math.round(value / 10) * 10;
        var applied = Math.abs(value - e.tdee);
        out.ok = true;
        out.status = "ok";
        out.value = value;
        out.bmr = e.bmr;
        out.tdee = e.tdee;
        out.delta = value - e.tdee;
        out.capped = need > 0 && applied < need - 5;
        out.monthsNeeded = applied > 0 && kg > 0 ? (kg * KCAL_PER_KG) / applied / DAYS_PER_MONTH : null;
        return out;
    };
    // Boya göre BKİ 18,5'e denk gelen en düşük hedef kilo (0,1 kg'a yukarı yuvarlanır). Boy geçersizse null.
    Calc.minTargetWeight = function (height) {
        if (!validNum(height)) {
            return null;
        }
        return Math.ceil(MIN_BMI * (height / 100) * (height / 100) * 10) / 10;
    };
    // Hedef bitiş tarihi ve kalan gün: startDate + months. Toplam süre (fullDays) DAYS_PER_MONTH ile güne çevrilir
    // (FORECAST_DAYS ile aynı yöntem) ve geçen gün sayısı kadar düşülür; böylece startDate=bugün olan migrasyon gününde
    // (elapsed=0) daysRemaining her zaman eski sabit-ay formülüyle birebir aynı gün sayısını verir, takvim ay uzunluğu
    // farkları (28/30/31 gün) sapma yaratmaz. endDate de aynı gün-sayma modelinden gelir (startDate + fullDays gün), böylece
    // ekrandaki "Bitiş" ile "Kalan gün" her zaman birbirini tutar.
    // g: { months, startDate }. asOf: YYYY-AA-GG.
    // Dönüş: { startDate, endDate, daysRemaining, effectiveDays, expired }.
    //   daysRemaining: ham kalan gün (negatif/0 olabilir; ekranda gösterilecek gerçek sayı budur, tabana vurulmamış).
    //   effectiveDays: yalnızca kalori formülünde kullanılır; 28 gün alt sınırına vurulmuş, tam süreyi aşmaz.
    //   expired: daysRemaining <= 0 ise true.
    Calc.goalDuration = function (g, asOf) {
        var fullDays = Math.max(1, Math.round(g.months * DAYS_PER_MONTH));
        var elapsed = Math.max(0, Util.diffDays(g.startDate, asOf));
        var daysRemaining = fullDays - elapsed;
        return {
            startDate: g.startDate,
            endDate: Util.addDays(g.startDate, fullDays),
            daysRemaining: daysRemaining,
            effectiveDays: Math.min(fullDays, Math.max(28, daysRemaining)),
            expired: daysRemaining <= 0,
        };
    };
    // Gün sayısını "ay + gün" olarak böler (ekrandaki "Kalan: X ay Y gün" için; DAYS_PER_MONTH ile tutarlı).
    // days <= 0 ise { months: 0, days: 0 } döner.
    Calc.splitDays = function (days) {
        if (!(days > 0)) {
            return { months: 0, days: 0 };
        }
        var m = Math.floor(days / DAYS_PER_MONTH);
        var d = days - Math.round(m * DAYS_PER_MONTH);
        if (d < 0) {
            m -= 1;
            d = days - Math.round(m * DAYS_PER_MONTH);
        }
        return { months: m, days: d };
    };
    // Kaydetmede hedef başlangıç tarihinin ne olacağı (tek kaynak; arayüz kuralı kendi içinde yeniden yazmaz).
    // Bugüne sıfırlanır: eski kayıtta tarih yoksa/geçersizse, hedef süre (months) ya da hedef türü (mode) değiştiyse
    // (ilk kurulum dahil). Diğer her durumda (hedef kilo, su, elle kalori, tema vb.) eski startDate korunur.
    // oldG: kayıtlı goals; newG: kaydedilecek goals; today: YYYY-AA-GG.
    Calc.nextGoalStartDate = function (oldG, newG, today) {
        if (!oldG || !Util.isDateString(oldG.startDate)) {
            return today;
        }
        if (oldG.mode !== newG.mode || oldG.months !== newG.months) {
            return today;
        }
        return oldG.startDate;
    };
    // Günlük kalori hedefi: manuelse kullanıcının girdiği değer, otomatikse güncel kiloya göre hesaplanan öneri.
    // Zayıflama/kilo almada gün sayısı Calc.goalDuration'ın effectiveDays'inden gelir (bkz. Calc.goalDuration);
    // detail.expired, hedef süresinin dolup dolmadığını taşır (ekrandaki uyarı buradan okunur, ayrıca hesap yapılmaz).
    // Dönüş: { source, value (hesaplanamıyorsa null), detail }
    Calc.dailyCalorieGoal = function (data, asOf) {
        var g = data.goals;
        if (g.calorieSource === "manual") {
            return { source: "manual", value: typeof g.calories === "number" ? g.calories : null, detail: null };
        }
        var cur = Calc.latestWeight(data, asOf);
        var needsGoal = g.mode === "lose" || g.mode === "gain";
        var overrideDays, expired = false;
        if (needsGoal && validNum(g.months) && Util.isDateString(g.startDate)) {
            var duration = Calc.goalDuration(g, asOf !== undefined ? asOf : Util.today());
            overrideDays = duration.effectiveDays;
            expired = duration.expired;
        }
        var detail = Calc.suggestCalories(data.profile, g, cur ? cur.weight : data.profile.startWeight, overrideDays);
        detail.expired = expired;
        return { source: "auto", value: detail.ok ? detail.value : null, detail: detail };
    };
    // Otomatik su önerisi (litre): kilo başına WATER_ML_PER_KG ml, 0,25 L'ye yuvarlanır ve izin verilen aralıkta tutulur.
    Calc.suggestWater = function (weight) {
        if (typeof weight !== "number" || !isFinite(weight) || weight <= 0) {
            return null;
        }
        var liters = Math.round((weight * WATER_ML_PER_KG) / 1000 / 0.25) * 0.25;
        return Math.min(SPEC.goals.waterLiters[1], Math.max(SPEC.goals.waterLiters[0], liters));
    };
    // Günlük su hedefi (litre): manuelse kullanıcının girdiği değer, otomatikse güncel kiloya göre hesaplanan öneri.
    // Dönüş: { source, value (hesaplanamıyorsa null) }
    Calc.dailyWaterGoal = function (data, asOf) {
        var g = data.goals;
        if (g.waterSource === "manual") {
            return { source: "manual", value: typeof g.waterLiters === "number" ? g.waterLiters : null };
        }
        var cur = Calc.latestWeight(data, asOf);
        return { source: "auto", value: Calc.suggestWater(cur ? cur.weight : data.profile.startWeight) };
    };
    // Kilo tahmini: hedef süre (ay) kadar ileriye bakar. Son 14 günde kalori girilen günlerin ortalamasına göre hesaplanır.
    // Dönüş: { status, ... }. status: "minor" | "reached" | "empty" | "surplus" | "deficit" | "stable" | "ok".
    // Kilo ver / kilo al: gün gün simülasyonla projected, loss/gain, capped, plateau, reachesTarget (kilo vermede ayrıca bmiLimited) döner.
    // status "underweight": kilo vermede BKİ 18,5'in altındaysa tahmin yapılmaz.
    // Tahminle birlikte confidence ("low" | "mid" | "high") ve weightAge (gün) döner.
    // status "lowIntake": ortalama alım güvenli alt sınırın altındaysa (kadın 1200, erkek 1500, diğer 1350 kcal) tahmin yapılmaz.
    // Kilo korumada projected/change hesaplanmaz; onun yerine monthlyChange (kg/ay), reliable ve minReliableDays döner.
    Calc.forecast = function (data, end) {
        var WINDOW_DAYS = 14,
            MIN_LOGGED_DAYS = 3,
            MIN_RELIABLE_DAYS = 7,
            MAX_KG_PER_WEEK = 1;
        var p = data.profile,
            g = data.goals,
            mode = g.mode;
        var FORECAST_DAYS = Math.max(1, Math.round(g.months * DAYS_PER_MONTH));
        var cur = Calc.latestWeight(data, end);
        var weight = cur ? cur.weight : p.startWeight;
        var out = { status: "ok", mode: mode, windowDays: WINDOW_DAYS, forecastDays: FORECAST_DAYS, months: g.months, weight: weight };
        if (p.age < 18) {
            out.status = "minor";
            return out;
        }
        if ((mode === "lose" && weight <= p.targetWeight) || (mode === "gain" && weight >= p.targetWeight)) {
            out.status = "reached";
            return out;
        }
        var heightM = p.height / 100;
        var bmi = weight / (heightM * heightM);
        out.bmi = bmi;
        if (mode === "lose" && isFinite(bmi) && bmi < MIN_BMI) {
            out.status = "underweight";
            return out;
        }
        // Yalnızca bitmiş ve en az bir ana öğünü girilmiş günler sayılır; bugünün kısmi kaydı alımı olduğundan düşük gösterir.
        var cals = Calc.collect(data, Util.addDays(end, -(WINDOW_DAYS - 1)), end).fullCalories;
        out.loggedDays = cals.length;
        if (cals.length < MIN_LOGGED_DAYS) {
            out.status = "empty";
            out.minDays = MIN_LOGGED_DAYS;
            return out;
        }
        var e = Calc.energy(p, weight);
        var bmr = e.bmr,
            tdee = e.tdee;
        var intake =
            Calc.values(cals).reduce(function (a, b) {
                return a + b;
            }, 0) / cals.length;
        var deficit = tdee - intake;
        out.bmr = bmr;
        out.tdee = tdee;
        out.intake = intake;
        out.deficit = deficit;
        out.lowIntake = intake < (p.gender === "Erkek" ? 1500 : p.gender === "Kadın" ? 1200 : 1350);
        // Ortalama alım güvenli alt sınırın altındaysa kilo tahmini yapılmaz (düşük alımı "hedefe ulaşılır" ile ödüllendirmemek için).
        if (out.lowIntake) {
            out.status = "lowIntake";
            return out;
        }
        // Güven: kayıt günü sayısı ve son kilo ölçümünün yaşı. Yüksek: ≥10 gün ve ölçüm ≤14 gün; Orta: ≥7 gün ve ölçüm ≤30 gün; aksi Düşük.
        var weightAge = cur ? Math.max(0, Util.diffDays(cur.date, end)) : null;
        out.weightAge = weightAge;
        out.confidence =
            weightAge !== null && cals.length >= 10 && weightAge <= 14 ? "high" : weightAge !== null && cals.length >= 7 && weightAge <= 30 ? "mid" : "low";
        var change = (-deficit * FORECAST_DAYS) / KCAL_PER_KG;
        // Gün gün ilerler: alım sabit kalır, günlük harcama her gün o günkü kiloya göre yeniden hesaplanır
        // (kilo azaldıkça harcama düşer, artıkça yükselir). Haftalık güvenli sınır günlük adıma bölünerek uygulanır.
        // Durma noktasına (hedef ya da kilo vermede BKİ alt sınırı) ulaşılırsa orada durur.
        function simulate(direction, stopWeight) {
            var w = weight,
                capped = false,
                reached = false,
                lastStep = 0;
            var cap = (direction < 0 ? MAX_KG_PER_WEEK : MAX_GAIN_KG_PER_WEEK) / 7;
            for (var i = 0; i < FORECAST_DAYS; i++) {
                var dw = (intake - Calc.energy(p, w).tdee) / KCAL_PER_KG;
                if (dw * direction <= 0) {
                    break;
                }
                if (Math.abs(dw) > cap) {
                    dw = direction * cap;
                    capped = true;
                }
                var next = w + dw;
                if ((direction < 0 && next <= stopWeight) || (direction > 0 && next >= stopWeight)) {
                    w = stopWeight;
                    reached = true;
                    lastStep = Math.abs(dw);
                    break;
                }
                w = next;
                lastStep = Math.abs(dw);
            }
            // Günlük değişim ~0,005 kg'ın (≈ 40 kcal) altına indiyse kilo bu alımla dengelenmiş sayılır.
            return { weight: w, capped: capped, reached: reached, plateau: !reached && lastStep < 0.005 };
        }
        if (mode === "lose") {
            if (deficit <= 0) {
                out.status = "surplus";
                return out;
            }
            var floorWeight = MIN_BMI * heightM * heightM;
            var stopLose = Math.max(p.targetWeight, floorWeight);
            var sl = simulate(-1, stopLose);
            out.capped = sl.capped;
            out.plateau = sl.plateau;
            out.bmiLimited = sl.reached && floorWeight > p.targetWeight;
            out.reachesTarget = sl.reached && !out.bmiLimited;
            out.loss = weight - sl.weight;
            out.projected = sl.weight;
        } else if (mode === "gain") {
            if (deficit >= 0) {
                out.status = "deficit";
                return out;
            }
            var sg = simulate(1, p.targetWeight);
            out.capped = sg.capped;
            out.plateau = sg.plateau;
            out.reachesTarget = sg.reached;
            out.gain = sg.weight - weight;
            out.projected = sg.weight;
        } else if (mode === "maintain") {
            // Kilo korumada kilo tahmini yapılmaz: bir yıl boyunca aynı açığın sürmesi gerçekçi değildir ve hedefle sınırlanamaz.
            // Bunun yerine korumak için günlük harcama ve mevcut alımla aylık kilo değişimi verilir.
            // Aylık değişim yalnızca en az MIN_RELIABLE_DAYS günlük kayıtla güvenilir sayılır.
            out.monthlyChange = (-deficit * DAYS_PER_MONTH) / KCAL_PER_KG;
            out.minReliableDays = MIN_RELIABLE_DAYS;
            out.reliable = cals.length >= MIN_RELIABLE_DAYS;
        } else {
            out.change = change;
            out.projected = weight + change;
            if (Math.abs(change) < 0.5) {
                out.status = "stable";
            }
        }
        return out;
    };
    Calc.values = function (list) {
        return list.map(function (x) {
            return x.value;
        });
    };

    /* ----------------------------------------------------------------------
       Depolama
    ---------------------------------------------------------------------- */
    var Store = {
        SPEC: SPEC,
        GENDERS: GENDERS,
        GOAL_MODES: GOAL_MODES,
        CALORIE_SOURCES: CALORIE_SOURCES,
        THEMES: THEMES,
        START_PAGES: START_PAGES,
        NAME_MAX: NAME_MAX,
    };
    var state = defaults();
    var storageOk = false;
    var loadIssue = null;
    var listeners = [];

    function testStorage() {
        try {
            var key = "__diyetistan_test__";
            global.localStorage.setItem(key, "1");
            var ok = global.localStorage.getItem(key) === "1";
            global.localStorage.removeItem(key);
            return ok;
        } catch (e) {
            return false;
        }
    }

    function safeSet(key, value) {
        try {
            global.localStorage.setItem(key, value);
        } catch (e) {
            /* yedek alınamadı, ana akışı bozma */
        }
    }

    // Eski adla kaydedilmiş veriyi yeni anahtara taşır. Yeni anahtar doluysa eskisine dokunulmaz; taşınamazsa eski
    // anahtar yerinde kalır, veri kaybolmaz.
    function migrateLegacyKeys() {
        LEGACY_KEYS.forEach(function (pair) {
            try {
                var old = global.localStorage.getItem(pair[0]);
                if (old === null || global.localStorage.getItem(pair[1]) !== null) {
                    return;
                }
                global.localStorage.setItem(pair[1], old);
                if (global.localStorage.getItem(pair[1]) === old) {
                    global.localStorage.removeItem(pair[0]);
                }
            } catch (e) {
                /* taşınamadı, eski anahtar yerinde kalır */
            }
        });
    }

    Store.init = function () {
        storageOk = testStorage();
        if (!storageOk) {
            loadIssue = {
                type: "unavailable",
                message:
                    "Tarayıcı depolaması (LocalStorage) kullanılamıyor; kayıtlar saklanamaz. Dosyayı Chrome ile açtığınızı ve site verilerine izin verildiğini kontrol edin.",
            };
            return;
        }
        migrateLegacyKeys();
        var raw = null;
        try {
            raw = global.localStorage.getItem(STORAGE_KEY);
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
            safeSet(CORRUPT_KEY, raw);
            loadIssue = {
                type: "corrupt",
                message:
                    "Kayıtlı veri okunamadı. Bozuk kopya ayrı bir anahtarda saklandı; varsayılan ayarlarla başlandı. Bir JSON yedeğiniz varsa Ayarlar sayfasından geri yükleyebilirsiniz.",
            };
            return;
        }
        var migrated = needsMigration(parsed);
        var res = sanitize(parsed);
        state = res.data;
        // Hedef başlangıç tarihi (goals.startDate) kayıtta yoksa ya da geçersizse sanitize() bugünü yazmıştır; bu değer
        // KALICI kaydedilmezse her açılışta (her gün) yeniden "bugün" olur ve hedef süre hiç ilerlemez. Bu yüzden bir kez
        // kaydedilir (bulut eşitlemesine de normal kayıt olarak gider). Hatalı kayıtlarda özgün veri korunur, yazılmaz.
        var needsStartDate = !(isObj(parsed) && isObj(parsed.goals) && Util.isDateString(parsed.goals.startDate));
        if (needsStartDate && !migrated && !res.errors.length) {
            persist();
        }
        if (migrated && !res.errors.length) {
            // Sürüm 1 -> 2 dönüşümü: eski ham kayıt güvence olarak ayrı anahtarda kalır, dönüştürülmüş veri kaydedilir.
            safeSet(PREMIGRATION_KEY, raw);
            persist();
        }
        if (res.errors.length) {
            safeSet(CORRUPT_KEY, raw);
            loadIssue = {
                type: "partial",
                message:
                    "Bazı kayıtlar geçersiz olduğu için atlandı (" + res.errors.length + "). Özgün veri ayrı bir anahtarda yedeklendi.",
            };
        }
    };
    // Kişisel bilgiler ve kişisel hedeflerin tamamı girilmeden uygulama kullanılamaz.
    Store.isSetupComplete = function () {
        var p = state.profile,
            g = state.goals;
        var numbers = [p.age, p.height, p.startWeight, p.targetWeight, g.months];
        if (g.waterSource === "manual") {
            numbers.push(g.waterLiters);
        }
        return (
            numbers.every(function (v) {
                return typeof v === "number" && isFinite(v);
            }) &&
            GENDERS.indexOf(p.gender) >= 0 &&
            Object.prototype.hasOwnProperty.call(ACTIVITY_LEVELS, p.activity) &&
            GOAL_MODES.indexOf(g.mode) >= 0 &&
            CALORIE_SOURCES.indexOf(g.calorieSource) >= 0 &&
            WATER_SOURCES.indexOf(g.waterSource) >= 0 &&
            typeof Calc.dailyWaterGoal(state).value === "number" &&
            typeof Calc.dailyCalorieGoal(state).value === "number"
        );
    };
    Store.status = function () {
        return { available: storageOk, issue: loadIssue };
    };
    Store.get = function () {
        return state;
    };
    Store.subscribe = function (fn) {
        listeners.push(fn);
    };
    function notify() {
        listeners.forEach(function (fn) {
            fn(state);
        });
    }

    function persist() {
        if (!storageOk) {
            return { ok: false, message: "Tarayıcı depolaması kullanılamadığı için kayıt saklanamadı." };
        }
        try {
            var s = JSON.stringify(state);
            global.localStorage.setItem(STORAGE_KEY, s);
            if (global.localStorage.getItem(STORAGE_KEY) !== s) {
                return { ok: false, message: "Kayıt yazıldı ancak doğrulanamadı. Değişiklik uygulanmadı." };
            }
            if (global.DiyetistanSync) {
                global.DiyetistanSync.push(s);
            }
            return { ok: true };
        } catch (e) {
            var quota = e && (e.name === "QuotaExceededError" || e.code === 22 || e.code === 1014);
            return {
                ok: false,
                message: quota
                    ? "Depolama alanı dolu; kayıt saklanamadı. Verilerinizi dışa aktarıp eski kayıtları temizleyin."
                    : "Kayıt saklanamadı: " + (e && e.message ? e.message : "bilinmeyen hata"),
            };
        }
    }

    // Değişikliği uygular, saklar ve doğrular. Başarısızsa önceki duruma döner.
    function update(mutator) {
        var snapshot = JSON.stringify(state);
        var result;
        try {
            result = mutator(state) || { ok: true };
        } catch (e) {
            state = JSON.parse(snapshot);
            return { ok: false, message: "İşlem tamamlanamadı: " + e.message };
        }
        if (result.ok === false) {
            state = JSON.parse(snapshot);
            return result;
        }
        var p = persist();
        if (!p.ok) {
            state = JSON.parse(snapshot);
            return p;
        }
        notify();
        return result;
    }
    function fail(message) {
        return { ok: false, message: message };
    }

    function sortByDate(list) {
        list.sort(function (a, b) {
            return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
        });
    }

    // Kilo kayıtları için ortak kaydetme.
    // merge: yeni kayıt eklerken aynı tarih varsa dolu alanlar mevcut kayda işlenir.
    function saveRecord(listKey, rec, fields, merge) {
        if (!Util.isDateString(rec.date)) {
            return fail("Geçerli bir tarih girin.");
        }
        if (rec.date > Util.today()) {
            return fail("Gelecek tarihli kayıt eklenemez.");
        }
        return update(function (s) {
            var list = s[listKey];
            var sameDate = list.filter(function (r) {
                return r.date === rec.date;
            })[0];
            var replaced = false;
            var target;
            if (rec.id) {
                target = list.filter(function (r) {
                    return r.id === rec.id;
                })[0];
                if (!target) {
                    return fail("Düzenlenen kayıt bulunamadı.");
                }
                if (target.locked === true) {
                    return fail("Başlangıç kaydı düzenlenemez.");
                }
                if (sameDate && sameDate.id !== rec.id) {
                    return fail("Bu tarihte başka bir kayıt zaten var.");
                }
                fields.forEach(function (f) {
                    target[f] = rec[f];
                });
                target.date = rec.date;
            } else if (sameDate) {
                if (sameDate.locked === true) {
                    return fail("Bu tarihte başlangıç kaydı var; düzenlenemez.");
                }
                replaced = true;
                fields.forEach(function (f) {
                    if (!merge || (rec[f] !== null && rec[f] !== "")) {
                        sameDate[f] = rec[f];
                    }
                });
            } else {
                var created = { id: Util.newId(), date: rec.date };
                fields.forEach(function (f) {
                    created[f] = rec[f];
                });
                list.push(created);
            }
            sortByDate(list);
            return { ok: true, replaced: replaced };
        });
    }
    Store.saveWeight = function (rec) {
        if (typeof rec.weight !== "number" || rec.weight < SPEC.weight[0] || rec.weight > SPEC.weight[1]) {
            return fail("Kilo " + SPEC.weight[0] + " – " + SPEC.weight[1] + " kg arasında olmalı.");
        }
        return saveRecord("weights", rec, rec.locked === true ? ["weight", "note", "locked"] : ["weight", "note"], false);
    };
    Store.deleteRecord = function (listKey, id) {
        return update(function (s) {
            var locked = s[listKey].filter(function (r) {
                return r.id === id && r.locked === true;
            })[0];
            if (locked) {
                return fail("Başlangıç kaydı silinemez.");
            }
            var before = s[listKey].length;
            s[listKey] = s[listKey].filter(function (r) {
                return r.id !== id;
            });
            return s[listKey].length === before ? fail("Kayıt bulunamadı.") : { ok: true };
        });
    };

    Store.saveDay = function (date, rawDay) {
        if (!Util.isDateString(date)) {
            return fail("Geçersiz tarih.");
        }
        var errors = [];
        var clean = cleanDay(rawDay, errors, date);
        if (errors.length) {
            return fail(errors[0]);
        }
        var has = Calc.dayHasData(clean);
        return update(function (s) {
            if (has) {
                clean.savedAt = new Date().toISOString();
                s.days[date] = clean;
            } else {
                delete s.days[date];
            }
            return { ok: true, empty: !has };
        });
    };

    Store.saveSettings = function (settings) {
        var p = settings.profile,
            g = settings.goals;
        if (GOAL_MODES.indexOf(g.mode) < 0) {
            return fail("Hedef türü seçimi geçersiz.");
        }
        if (CALORIE_SOURCES.indexOf(g.calorieSource) < 0) {
            return fail("Kalori hedefi seçimi geçersiz.");
        }
        if (g.mode === "maintain" && !(typeof p.targetWeight === "number" && isFinite(p.targetWeight) && p.targetWeight > 0)) {
            return fail("Kilo korumada korunacak kilo girilmelidir.");
        }
        if (g.mode === "lose" && p.targetWeight >= p.startWeight) {
            return fail("Zayıflama hedefinde hedef kilo, başlangıç kilosundan düşük olmalı.");
        }
        // Hedef kilo, sağlıklı BKİ alt sınırının (18,5) altına inemez.
        if (g.mode === "lose") {
            var minTarget = Calc.minTargetWeight(p.height);
            if (minTarget !== null && p.targetWeight < minTarget) {
                return fail("Hedef kilon BKİ 18,5'in altına iniyor. Boyuna göre hedef kilo en az " + String(minTarget).replace(".", ",") + " kg olmalı; hekiminle ya da diyetisyeninle konuşabilirsin.");
            }
        }
        if (g.mode === "gain" && p.targetWeight <= p.startWeight) {
            return fail("Kilo alma hedefinde hedef kilo, başlangıç kilosundan yüksek olmalı.");
        }
        if (WATER_SOURCES.indexOf(g.waterSource) < 0) {
            return fail("Su hedefi seçimi geçersiz.");
        }
        if (g.waterSource === "manual") {
            if (
                typeof g.waterLiters !== "number" ||
                g.waterLiters < SPEC.goals.waterLiters[0] ||
                g.waterLiters > SPEC.goals.waterLiters[1]
            ) {
                return fail("Günlük su " + SPEC.goals.waterLiters[0] + " – " + SPEC.goals.waterLiters[1] + " litre arasında olmalı.");
            }
        } else {
            g.waterLiters = null;
        }
        if (g.calorieSource === "manual") {
            if (typeof g.calories !== "number" || g.calories < SPEC.goals.calories[0] || g.calories > SPEC.goals.calories[1]) {
                return fail("Günlük kalori " + SPEC.goals.calories[0] + " – " + SPEC.goals.calories[1] + " kcal arasında olmalı.");
            }
        } else {
            g.calories = null;
            if (p.age < 18) {
                return fail("18 yaş altında kalori hedefi otomatik hesaplanmaz; Manuel'i seçip kaloriyi kendiniz girin.");
            }
        }
        if (GENDERS.indexOf(p.gender) < 0) {
            return fail("Cinsiyet seçimi geçersiz.");
        }
        if (!Object.prototype.hasOwnProperty.call(ACTIVITY_LEVELS, p.activity)) {
            return fail("Aktivite seviyesi seçimi geçersiz.");
        }
        // startDate Ayarlar arayüzünden Calc.nextGoalStartDate ile gelir; hiç gelmediyse bugüne tamamlanır, biçimi bozuksa hata verir.
        if (g.startDate !== undefined && g.startDate !== null && !Util.isDateString(g.startDate)) {
            return fail("Hedef başlangıç tarihi geçersiz.");
        }
        if (!Util.isDateString(g.startDate)) {
            g.startDate = Util.today();
        }
        if (typeof p.name !== "string" || p.name.trim().length > NAME_MAX) {
            return fail("Ad en fazla " + NAME_MAX + " karakter olabilir.");
        }
        if (typeof p.surname !== "string" || p.surname.trim().length > NAME_MAX) {
            return fail("Soyad en fazla " + NAME_MAX + " karakter olabilir.");
        }
        p.name = p.name.trim();
        p.surname = p.surname.trim();
        var theme = settings.theme;
        if (theme !== undefined && THEMES.indexOf(theme) < 0) {
            return fail("Tema seçimi geçersiz.");
        }
        var startPage = settings.startPage;
        if (startPage !== undefined && START_PAGES.indexOf(startPage) < 0) {
            return fail("Açılış sayfası seçimi geçersiz.");
        }
        return update(function (s) {
            s.profile = p;
            s.goals = g;
            // Kilitli "Başlangıç" kaydı yalnızca Ayarlar'daki başlangıç kilosuyla birlikte güncellenir.
            s.weights.forEach(function (r) {
                if (r.locked === true) {
                    r.weight = p.startWeight;
                }
            });
            if (theme !== undefined) {
                s.settings.theme = theme;
            }
            if (startPage !== undefined) {
                s.settings.startPage = startPage;
            }
            return { ok: true };
        });
    };

    // "Süreyi bugünden yeniden başlat": yalnızca goals.startDate'i bugüne çeker; başka hiçbir ayara dokunmaz.
    Store.restartGoalDuration = function () {
        return update(function (s) {
            s.goals.startDate = Util.today();
            return { ok: true };
        });
    };

    // "Ana ekrana ekle" penceresi kapatıldı: bir daha gösterilmez (hesaba kaydedilir).
    Store.markInstallHintSeen = function () {
        return update(function (s) {
            s.settings.installHintSeen = true;
            return { ok: true };
        });
    };

    // Yalnızca ad-soyadı günceller (yönetici değişikliğinin yerele işlenmesi); başka hiçbir ayara dokunmaz.
    Store.setProfileName = function (name, surname) {
        if (typeof name !== "string" || typeof surname !== "string") {
            return fail("Ad ve soyad geçersiz.");
        }
        var n = name.trim();
        var sn = surname.trim();
        if (!n || !sn || n.length > NAME_MAX || sn.length > NAME_MAX) {
            return fail("Ad ve soyad geçersiz.");
        }
        if (state.profile.name === n && state.profile.surname === sn) {
            return { ok: true, unchanged: true };
        }
        return update(function (st) {
            st.profile.name = n;
            st.profile.surname = sn;
            return { ok: true };
        });
    };

    // Öğün şablonu ekler veya günceller. id verilirse düzenleme olur; foods verilmezse yalnızca ad değişir.
    // Silme için genel Store.deleteRecord("templates", id) kullanılır.
    Store.saveTemplate = function (rec) {
        var name = String(rec.name || "").trim();
        if (!name) {
            return fail("Şablon adı boş olamaz.");
        }
        if (name.length > TEMPLATE_NAME_MAX) {
            return fail("Şablon adı en fazla " + TEMPLATE_NAME_MAX + " karakter olabilir.");
        }
        var foods = null;
        if (rec.foods !== undefined) {
            var errors = [];
            foods = cleanTemplateFoods(rec.foods, errors, "Şablon");
            if (errors.length) {
                return fail(errors[0]);
            }
            if (!foods.length) {
                return fail("Şablonda en az bir yemek olmalı.");
            }
        }
        return update(function (s) {
            var key = Util.nameKey(name);
            var clash = s.templates.filter(function (t) {
                return Util.nameKey(t.name) === key && t.id !== rec.id;
            })[0];
            if (clash) {
                return fail("Bu isimde bir şablon zaten var.");
            }
            if (rec.id) {
                var target = s.templates.filter(function (t) {
                    return t.id === rec.id;
                })[0];
                if (!target) {
                    return fail("Düzenlenen şablon bulunamadı.");
                }
                target.name = name;
                if (foods) {
                    target.foods = foods;
                }
            } else {
                if (!foods) {
                    return fail("Şablonda en az bir yemek olmalı.");
                }
                if (s.templates.length >= TEMPLATE_MAX) {
                    return fail("En fazla " + TEMPLATE_MAX + " şablon saklanabilir. Önce Ayarlar'dan bir şablonu silin.");
                }
                s.templates.push({ id: Util.newId(), name: name, foods: foods });
            }
            sortProducts(s.templates);
            return { ok: true };
        });
    };

    /* ----------------------------------------------------------------------
       Dışa / içe aktarma, yedek, sıfırlama
    ---------------------------------------------------------------------- */
    Store.exportJSON = function () {
        return JSON.stringify({ app: APP_ID, version: DATA_VERSION, exportedAt: new Date().toISOString(), data: state }, null, 2);
    };

    Store.parseImport = function (text) {
        var obj;
        try {
            obj = JSON.parse(text);
        } catch (e) {
            return fail("Dosya geçerli bir JSON değil.");
        }
        if (!isObj(obj) || (obj.app !== APP_ID && obj.app !== LEGACY_APP_ID) || !isObj(obj.data)) {
            return fail("Bu dosya bir Diyetistan yedeği değil.");
        }
        var res = sanitize(obj.data);
        if (res.errors.length) {
            return fail("Dosyadaki veriler doğrulanamadı: " + res.errors.slice(0, 3).join(" "));
        }
        return {
            ok: true,
            data: res.data,
            summary: {
                weights: res.data.weights.length,
                templates: res.data.templates.length,
                days: Object.keys(res.data.days).length,
            },
        };
    };

    function saveBackup() {
        safeSet(BACKUP_KEY, JSON.stringify(state));
    }

    function replaceState(data) {
        return update(function () {
            state = data;
            return { ok: true };
        });
    }
    Store.applyImport = function (data) {
        saveBackup();
        return replaceState(data);
    };
    Store.reset = function () {
        saveBackup();
        return replaceState(defaults());
    };

    function csvCell(v) {
        if (v === null || v === undefined) {
            return "";
        }
        var s = typeof v === "number" ? String(v).replace(".", ",") : String(v);
        return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    function csvRows(rows) {
        return rows
            .map(function (r) {
                return r.map(csvCell).join(";");
            })
            .join("\r\n");
    }

    // Excel (TR) uyumlu: noktalı virgül ayırıcı, ondalık virgül, UTF-8 BOM.
    Store.exportCSV = function () {
        var s = state;
        var parts = [];
        parts.push(
            "# Profil ve Hedefler\r\n" +
                csvRows([
                    ["Alan", "Değer"],
                    ["Ad", s.profile.name],
                    ["Soyad", s.profile.surname],
                    ["Yaş", s.profile.age],
                    ["Cinsiyet", s.profile.gender],
                    ["Aktivite seviyesi", s.profile.activity],
                    ["Boy (cm)", s.profile.height],
                    ["Başlangıç kilosu (kg)", s.profile.startWeight],
                    ["Hedef kilo (kg)", s.profile.targetWeight],
                    ["Hedef türü", s.goals.mode],
                    ["Hedef süre (ay)", s.goals.months],
                    ["Hedef başlangıç tarihi", s.goals.startDate],
                    ["Kalori hedefi kaynağı", s.goals.calorieSource],
                    ["Günlük kalori (kcal)", Calc.dailyCalorieGoal(s).value],
                    ["Su hedefi kaynağı", s.goals.waterSource],
                    ["Günlük su (L)", Calc.dailyWaterGoal(s).value],
                ]),
        );
        parts.push(
            "# Kilo Kayıtları\r\n" +
                csvRows(
                    [["Tarih", "Kilo (kg)", "Not"]].concat(
                        s.weights.map(function (r) {
                            return [r.date, r.weight, r.note];
                        }),
                    ),
                ),
        );
        parts.push(
            "# Öğün Şablonları\r\n" +
                csvRows(
                    [["Şablon", "Yemek", "Kalori (kcal)"]].concat(
                        s.templates.reduce(function (rows, t) {
                            return rows.concat(
                                t.foods.map(function (f) {
                                    return [t.name, f.name, f.calories];
                                }),
                            );
                        }, []),
                    ),
                ),
        );
        // Öğün sütunları: 3 sabit ana öğün ve ara öğün; eski kayıtlarda daha fazla öğün varsa onlar da eklenir.
        var mealCols = MEAL_COUNT_DEFAULT;
        Object.keys(s.days).forEach(function (k) {
            mealCols = Math.max(mealCols, s.days[k].meals.length);
        });
        var snackCols = SNACK_COUNT_DEFAULT;
        Object.keys(s.days).forEach(function (k) {
            snackCols = Math.max(snackCols, s.days[k].snacks.length);
        });
        var head = ["Tarih"];
        for (var i = 0; i < mealCols; i++) {
            head.push(Calc.mealName(i) + " yemek", Calc.mealName(i) + " kalori");
        }
        for (var si = 0; si < snackCols; si++) {
            head.push(Calc.snackName(si) + " yemek", Calc.snackName(si) + " kalori");
        }
        head.push(
            "Toplam kalori",
            "Toplam protein (g)",
            "Toplam karbonhidrat (g)",
            "Toplam yağ (g)",
            "Toplam şeker (g)",
            "Su (ml)",
            "Kahve (tatlı kaşığı)",
            "Laktozsuz süt (ml)",
            // "Tatlı isteği" bir puandır (1-10); "Toplam şeker (g)" sütunundan ayrı tutulur.
            "Tatlı isteği",
            "Açlık hissi",
        );
        var dayRows = [head];
        Object.keys(s.days)
            .sort()
            .forEach(function (k) {
                var d = s.days[k];
                var t = Calc.dayTotals(d);
                var row = [k];
                for (var j = 0; j < mealCols; j++) {
                    var m = d.meals[j];
                    row.push(m ? Calc.mealText(m).split("\n").join("; ") : "", m ? m.calories : null);
                }
                for (var sj = 0; sj < snackCols; sj++) {
                    var sn = d.snacks[sj];
                    row.push(sn ? Calc.mealText(sn).split("\n").join("; ") : "", sn ? sn.calories : null);
                }
                var mc = Calc.dayMacros(d);
                function round1(v) {
                    return mc.has ? Math.round(v * 10) / 10 : null;
                }
                row.push(
                    t.calories,
                    round1(mc.protein),
                    round1(mc.carbs),
                    round1(mc.fat),
                    round1(mc.sugar),
                    d.waterMl,
                    d.coffeeSpoons,
                    d.milkMl,
                    d.sweet,
                    d.hunger,
                );
                dayRows.push(row);
            });
        parts.push("# Günlük Kayıtlar\r\n" + csvRows(dayRows));
        return "\uFEFF" + parts.join("\r\n\r\n") + "\r\n";
    };

    global.DiyetistanUtil = Util;
    global.DiyetistanCalc = Calc;
    global.DiyetistanStore = Store;
})(window);
