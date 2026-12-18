# Diyetistan

Vanilla JS + Supabase ile yazılmış, Türkçe arayüzlü beslenme/kilo takip uygulaması. GitHub Pages üzerinden yayınlanır
(https://okanefe0101.github.io/diyetistan/). Depo herkese açıktır: **depoya `.env`, gizli anahtar ya da `service_role` anahtarı yüklenmez.**
Uygulama mobilde **webview / ana ekran uygulaması** olarak kullanılır ve orada **sayfa yenileme yolu yoktur** (bölüm 2.1).

## Klasör yapısı

| Yol | Ne işe yarar |
| --- | --- |
| `index.html` | Tek sayfa. Sürüm sayısı (`DIYETISTAN_BUILD`), CSS ve ilk script satırları burada. |
| `version.json` | Sunucudaki yayın numarası (`build`). Kullanıcıların cihazı buna bakar. |
| `assets/css/` | `reset.css`, `style.css`, `auth.css` |
| `assets/js/` | `update.js`, `config.js`, `auth.js`, `sidebar.js` (index.html yükler); `storage.js`, `database.js`, `charts.js`, `admin.js`, `app.js`, `notifications.js`, `presence.js`, `feedback.js`, `friends.js` (auth.js yükler) |
| `supabase/functions/` | Edge Function kaynakları |
| `tools/surum-kontrol.py` | Sürüm kuralını otomatik denetleyen betik (bölüm 12). Tarayıcıya yüklenmez. |
| `manifest.json`, `assets/icons`, `assets/logo` | Ana ekrana ekleme, simgeler |

---

# !!! SÜRÜM KURALI – HER DEĞİŞİKLİKTE UYGULANIR, ATLANMAZ !!!

Bu bölüm projenin en önemli kuralıdır. Kural atlanırsa kullanıcılar yeni sürümü **hiç görmez** ve hata da vermez; yayın
yapılmış gibi görünür ama ekranda eski kod çalışır. Webview'de yenileme yolu olmadığı için kullanıcı kendi başına çıkamaz.

## 0. Altın kurallar (özet)

1. **Değişen her dosyanın `?v=N` numarası artar.** Zincirin her halkası dahil (bölüm 3). `auth.js` değişirse `index.html`'deki `auth.js?v` de artar.
2. **Tarayıcıya yüklenen herhangi bir dosya değişirse build artar.** `DIYETISTAN_BUILD` (`index.html`) ve `version.json` `build` **aynı** yeni sayı olur.
3. **Aynı build ile ikinci kez yayın yapılmaz.** Düzeltme yayını da yeni build ister. Build sayısı hiçbir zaman **düşürülmez**.
4. **Teslim/yayın öncesi `tools/surum-kontrol.py` çalıştırılır.** Hata verirse yayınlanmaz (bölüm 12).
5. **Yayından sonra `version.json` açılıp build sayısı gözle doğrulanır** (bölüm 7).
6. **`update.js` zamanlayıcısı (`INTERVAL` = 20 sn) büyütülmez/durdurulmaz** (bölüm 2.1).

## 1. Neden bu kural var?

- Uygulama ana ekrana eklenince (özellikle iPhone) sayfayı yenilemenin yolu yoktur.
- Tarayıcı dosyaları önbellekte tutar. Dosya adının sonundaki `?v=N` numarası değişmezse tarayıcı **eski dosyayı kullanmaya devam eder**.
- Kullanıcı yeni sürüme yalnızca **"Yeni sürüm hazır" penceresinden** geçer. Bu pencereyi `assets/js/update.js` gösterir.

## 2. "Yeni sürüm hazır" penceresi ne zaman çıkar?

Yalnızca şu durumda çıkar:

> sunucudaki `version.json` içindeki **`build`** sayısı, kullanıcının açık olan sayfasındaki **`DIYETISTAN_BUILD`** sayısından **büyükse**.

Sonuçları:

- Build sayısı artmazsa pencere **çıkmaz**, dosyalar değişmiş olsa bile.
- **Aynı build ile ikinci kez yayın yapılırsa**, o build'i zaten açmış olan cihazlarda pencere çıkmaz.
- Pencere çıktıktan sonra bile yeni kod ancak dosyaların `?v=N` numaraları arttıysa gelir (bölüm 3).
- Sayfayı kendisi yenileyen ya da uygulamayı baştan açan kullanıcı zaten yeni `index.html`'i alır; ona modal çıkmaz, çünkü sayfa ile sunucu aynı build'dedir. Bu normaldir.

## 2.1. Mobil webview / ana ekran uygulaması: modal KENDİLİĞİNDEN açılmalı

Bu uygulama mobilde webview olarak kullanılır ve **orada sayfa yenileme yolu yoktur**. Bu yüzden tasarım şudur: yayın tamamlanır
tamamlanmaz, kullanıcı uygulamadaysa **"Yeni sürüm hazır" penceresi kendiliğinden açılır**; kullanıcı "Yenile"ye basarak güncellemeyi alır.
Kullanıcının bir şey yapmasını (uygulamayı kapatmak, sekme değiştirmek, ekrana dokunmak) beklemeyiz.

Bunu sağlayan şey `assets/js/update.js` içindeki **zamanlayıcıdır**:

- Uygulama öndeyken her **20 saniyede** (`INTERVAL`) `version.json` kontrol edilir. Dosya birkaç bayttır, maliyeti önemsizdir.
- "Öne gelme", "odak" ve "ekrana dokunma" olayları yalnızca **yedektir**. Webview'de bu olaylar güvenilir tetiklenmez
  (iPhone uygulamayı dondurabilir, olay hiç gelmeyebilir). Asıl güvence zamanlayıcıdır.
- **`INTERVAL`, `MIN_GAP`, `INTERACTION_GAP` değerleri büyütülmez** (dakikalar mertebesine çıkarılırsa modal gecikir ve proje amacı bozulur).
  Yeni bir özellik eklerken bu zamanlayıcıyı durdurma ya da yavaşlatma. Kontrol betiği `INTERVAL` 60 sn'yi aşarsa hata verir.
- Beklenen gecikme: GitHub Pages'in push sonrası siteyi yayınlaması (genelde 1-3 dk, bizim elimizde değil) **+ en çok yaklaşık 20 sn**.
- 08.12.2026'da gerçek telefonda doğrulandı: uygulama açıkken build yayınlanınca modal yaklaşık 5 sn içinde kendiliğinden açıldı.

## 3. Sürüm zinciri

Tarayıcı dosyaları şu sırayla yükler. **Zincirin her halkası değişirse kendi numarası da artmalıdır.**

```
index.html
 ├─ DIYETISTAN_BUILD        (index.html içinde, ör. window.DIYETISTAN_BUILD = 24)
 ├─ assets/css/*.css?v=N    (index.html içindeki <link> satırları)
 ├─ assets/js/update.js?v=N
 ├─ assets/js/config.js?v=N
 ├─ assets/js/sidebar.js?v=N
 └─ assets/js/auth.js?v=N   (index.html içindeki <script> satırı)
      └─ buildScripts() listesi (auth.js içinde):
           storage.js?v=N, database.js?v=N, charts.js?v=N, snow.js?v=N (yılbaşı, geçici),
           admin.js?v=N (yalnızca admin), app.js?v=N,
           notifications.js?v=N, presence.js?v=N, feedback.js?v=N, friends.js?v=N

version.json  →  { "build": N }   (DIYETISTAN_BUILD ile AYNI olmalı)
```

**En sık unutulan halka:** `app.js`, `charts.js` gibi dosyalardan biri değişince `auth.js` içindeki listede onun numarası
artırılır. Ama bu, `auth.js` dosyasının **kendisini** de değiştirir. O zaman `index.html` içindeki `auth.js?v=N` de
artırılmalıdır. Artırılmazsa tarayıcı eski `auth.js`'i önbellekten alır, eski listeyi çalıştırır, yeni `app.js` hiç yüklenmez.

## 4. Hangi değişiklikte neyi artıracağım?

| Değişen dosya | Artırılacaklar |
| --- | --- |
| `assets/css/style.css` (ya da `reset.css`, `auth.css`) | `index.html` içindeki ilgili `?v` + **build** |
| `assets/js/app.js` (ya da `storage.js`, `database.js`, `charts.js`, `admin.js`, `notifications.js`, `presence.js`, `feedback.js`, `friends.js`) | `auth.js` içindeki listede ilgili `?v` **+ `index.html` içindeki `auth.js?v`** + **build** |
| `assets/js/auth.js` | `index.html` içindeki `auth.js?v` + **build** |
| `assets/js/update.js`, `config.js`, `sidebar.js` | `index.html` içindeki ilgili `?v` + **build** |
| `index.html` ya da `manifest.json` | **build** |
| `version.json` | Yalnızca build'in kendisi |
| `README.md`, `tools/`, `supabase/` | Hiçbiri (tarayıcıya yüklenmez) |

**Ekrandaki sürüm yazısı** (Ayarlar sayfasının en altı, ör. "Sürüm 1.86") için ayrıca bir işlem gerekmez: build artınca kendiliğinden artar (bölüm 14).

**İkon dosyası (`assets/icons/sprite.svg`)** değişirse tüm `sprite.svg?v=N` bağlantılarındaki sayı (index.html ve JS dosyaları) birlikte artırılır; değişen JS dosyalarının `?v` numarası ve **build** de artar.

"**build**" demek: `index.html` içindeki `DIYETISTAN_BUILD` **ve** `version.json` içindeki `build`, ikisi de **aynı sayıya** artar
(son yayındakinden en az 1 büyük). Yalnızca yorum satırı değişse bile dosya değişmiş sayılır; yukarıdaki tablo geçerlidir.

## 5. Adım adım yayın

1. Değişikliği yap.
2. Tabloya (bölüm 4) göre değişen her dosyanın `?v=N` numarasını 1 artır (zincirdeki `auth.js` halkası dahil).
3. `DIYETISTAN_BUILD` (index.html) ve `version.json` içindeki `build` sayısını **aynı** yeni sayıya getir.
4. **`python3 tools/surum-kontrol.py <yeni klasör> <son yayın klasörü>` çalıştır** (bölüm 12). "TAMAM" görmeden devam etme.
5. Bölüm 6'daki kontrol listesini işaretle.
6. Commit + push (değişen **tüm** dosyalar commit'e dahil olmalı). GitHub Pages'in dağıtımını bekle.
7. **Yayından sonra doğrula** (bölüm 7).

## 6. Yayından önce zorunlu kontrol listesi

- [ ] `tools/surum-kontrol.py` "TAMAM" verdi mi? (Uyarı varsa nedenini anla.)
- [ ] İçeriği değişen her dosyanın `?v=N` numarası arttı mı? (`index.html`'de görünenler **ve** `auth.js` listesindekiler)
- [ ] `auth.js` değiştiyse `index.html` içindeki `auth.js?v=N` de arttı mı?
- [ ] `DIYETISTAN_BUILD`, son yayındakinden **büyük** mü ve `version.json` `build` ile **aynı** mı?
- [ ] Aynı build ile ikinci kez yayın yapmıyorum, değil mi? (Düzeltme de yeni build ister.)
- [ ] `update.js` içinde `SHOW_STATUS = false` mı? (Teşhis yazısı normalde kapalıdır.)
- [ ] Değişen tüm dosyalar commit'e dahil mi? (Yalnızca bir kısmı yüklenirse zincir kopar.)

## 7. Yayından sonra doğrulama

1. Tarayıcıda `https://okanefe0101.github.io/diyetistan/version.json` aç. Beklenen: yeni build sayısı.
   - Eski sayı görünüyorsa Pages henüz dağıtmamış ya da push eksik; bekle ya da kontrol et.
2. **Modal testi (telefonda):** Uygulamayı eski sürümde **açık** tut, yenileme/kapatma yapma. Yayın tamamlanınca en geç yaklaşık 20 sn içinde
   "Yeni sürüm hazır" kendiliğinden açılmalı.
3. "Yenile"ye bas. Beklenen: yeni arayüz.
4. Modal çıkmıyorsa: `version.json` ne diyor? Cihazda sayfa zaten yenilenmiş mi? Gerekirse teşhis yazısını aç (bölüm 13).

## 8. Sorun giderme

| Belirti | Büyük olasılıkla sebep | Çözüm |
| --- | --- | --- |
| Pencere çıkmıyor, `version.json` eski build'i gösteriyor | Yayın tamamlanmadı ya da push eksik | Dağıtımı bekle, dosyaların gerçekten yüklendiğini kontrol et |
| Pencere çıkmıyor, `version.json` yeni build'i gösteriyor, ama cihazda zaten o build açık | Aynı build ile ikinci yayın ya da sayfa zaten yenilenmiş | Gerekirse build'i 1 daha artırıp yeniden yayınla |
| Pencere çıktı, "Yenile"den sonra yine **eski ekran** | `auth.js?v` (ya da başka `?v`) artırılmadı, önbellekteki eski dosya kullanılıyor | Zincirdeki unutulan `?v`'yi artır + build artır |
| Pencere dakikalar sonra çıkıyor | `update.js` `INTERVAL` büyütülmüş ya da zamanlayıcı bozulmuş | `INTERVAL` = 20 sn olmalı (bölüm 2.1) |
| "Güncelleme tamamlanamadı" | Sayfa önbelleği henüz tazelenmedi | Birkaç dakika sonra "Tekrar dene" |

## 9. Geri alma

- Önceki commit'e dön (`git revert`) ya da değişen dosyaları eski halleriyle yeniden yükle.
- Geri aldığın yayını da **yeni, daha yüksek bir build** ile yayınla. Build sayısını **düşürme**: yeni sürümü açmış cihazlar eski build'i
  "güncel" sanıp pencere göstermez ve yeni sürümde takılı kalır.

## 10. Yapay zeka (Claude vb.) ile çalışırken

- Bu bölümü (SÜRÜM KURALI) her oturumun başında oku.
- Dosyaları/paketi teslim etmeden önce **`tools/surum-kontrol.py`'yi son yayınla karşılaştırarak çalıştır** ve sonucunu kullanıcıya bildir. "TAMAM" yoksa teslim etme.
- Sürüm sayıları aynı bilgiyi birçok yerde tekrar eder (`index.html` içindeki satırlar, `auth.js` listesi, `version.json`); tek bir yeri düzeltmek yetmez.
- "Güncelleme gelmedi" şikâyetinde önce tahmin yürütme: `version.json` ve (açıksa) teşhis yazısı ne diyor, sorusuyla başla; sonra bölüm 8'e bak.
- Bu kuralla çelişen bir istek gelirse önce sor.

## 11. Yaşanan olaylar (08.12.2026) ve alınan önlemler

Aynı gün üç kez güncelleme kullanıcıya ulaşmadı. Kök nedenler ve önlemleri:

| # | Ne oldu | Kök neden | Önlem |
| --- | --- | --- | --- |
| 1 | `app.js` değişti, `auth.js` listesindeki `app.js?v` artırıldı, build artırıldı; ama ekranda eski tablo çıktı | `auth.js` dosyasının **kendisi** değişti ama `index.html`'deki `auth.js?v` artırılmadı; tarayıcı eski `auth.js`'i önbellekten aldı | Zincir bölüm 3'te anlatıldı; betik bunu yakalar (bölüm 12) |
| 2 | Düzeltilmiş dosyalar yüklendi ama "Yeni sürüm hazır" hiç çıkmadı | Build sayısı aynı kaldı (19 → 19); cihazda o build zaten açıktı | "Aynı build ile ikinci yayın yapılmaz" (bölüm 0 ve 9); betik build artışını denetler |
| 3 | Uygulama açıkken modal dakikalarca gelmedi | Kontrol olay tabanlıydı (öne gelme/dokunma), zamanlayıcı 10 dk'ydı; webview'de olaylar güvenilmez | `INTERVAL` 20 sn'ye indi (bölüm 2.1); betik `INTERVAL` > 60 sn ise hata verir |

## 12. Kontrol betiği: `tools/surum-kontrol.py`

Salt okunurdur, ağa bağlanmaz. Python 3 gerekir.

```
python3 tools/surum-kontrol.py <YENİ_KLASÖR> <SON_YAYINLANAN_KLASÖR>
```

Son yayınlanan klasörü almak için (git ile): `mkdir son && git archive HEAD | tar -x -C son` (değişiklikleri commit etmeden önce).
Ya da son yayında kullandığın zip'i bir klasöre aç.

Denetledikleri: değişen dosyaların `?v` numarası arttı mı (auth.js zinciri dahil), tarayıcıya yüklenen bir dosya değiştiyse build arttı mı,
`index.html` ve `version.json` build'i eşit mi, `update.js` `INTERVAL` ≤ 60 sn mi. Uyarı: `SHOW_STATUS = true` ise.
Çıkış kodu 0 = TAMAM, 1 = HATA (yayınlama). `README.md`, `tools/`, `supabase/` değişiklikleri build gerektirmez.

## 13. Teşhis yazısı (`SHOW_STATUS`)

`update.js` içindeki `SHOW_STATUS` normalde **`false`**'tur. `true` yapılırsa sol altta küçük bir yazı görünür:
`Sürüm N · sunucu M · saat ✓`. N sayfanın build'i, M sunucudan okunan build'dir, `✓/✗` son kontrolün başarısını gösterir;
`↻` bu açılışın, eski sayfanın otomatik tazelenmesiyle geldiğini belirtir. Güncelleme sorunlarını teşhis etmek için geçici açılır.
Açmak ve kapatmak da birer değişikliktir: `update.js?v` ve build artırılır. Test bitince tekrar `false` yapılır.
Yayın öncesi kontrol betiği `true` ise uyarı verir.

## 14. Ekranda görünen sürüm (Ayarlar > "Sürüm 1.xx")

Ayarlar sayfasının **en altında** (Veri Yönetimi kartının dışında, ortalanmış, küçük ve soluk) tek satır görünür; yazı her yayında build ile değişir (build 85 → `Sürüm 1.85`, build 86 → `Sürüm 1.86`).

- **Kaynağı yalnızca build'dir.** Yazı, sayfadaki `DIYETISTAN_BUILD` sayısından `app.js` içindeki `renderVersion()` ile hesaplanır. Elle sürüm yazılmaz; `version.json`'a ya da başka bir yere ayrı "görünen sürüm" alanı EKLENMEZ (iki yerde tutulan sayı uyuşmaz ve ek denetim gerektirir).
- **Biçim (yüzlük devir):** ana sürüm = `build / 100` (tam kısım) + 1, ara sürüm = `build % 100`.

  | build | ekranda |
  | --- | --- |
  | 84 | Sürüm 1.84 |
  | 85 | Sürüm 1.85 |
  | 86 | Sürüm 1.86 |
  | 87 | Sürüm 1.87 |
  | 99 | Sürüm 1.99 |
  | 100 | Sürüm 2.0 |
  | 101 | Sürüm 2.1 |
  | 200 | Sürüm 3.0 |

- **Yayında yapılacak ek bir şey yoktur.** Her yayında build zaten artar (bölüm 0); yazı onunla birlikte güncellenir. Build'i asla düşürme kuralı (bölüm 9) bu yazı için de geçerlidir.
- Bu yazı kullanıcının **açık olan sayfasının** sürümünü gösterir, sunucudakini değil. Eski sürümde kalan cihaz eski sürümü görür; hata bildirimlerinde "hangi sürümdesin?" sorusu için ekran görüntüsü yeterlidir.
- Yazıyı basan kod, işaretleme ve stil: `index.html` (`data-app-version`), `assets/js/app.js` (`renderVersion`), `assets/css/style.css` (`.settings-version`).
- Bu özellik build 85 ile eklendi (17.12.2026); sonraki her yayında yazı kendiliğinden bir artar, tabloyu ya da bu bölümü güncellemek gerekmez. Yapay zeka oturumları: bu yazıyı sabit bir metne çevirme, ayrı bir sürüm numarası ekleme ve "sürüm kuralıyla çelişiyor" diye geri alma.

## 15. Yönetim sayfası: kullanıcı listesi sayfalaması ve tarih simgesi (build 86)

- **Sayfalama (yalnızca arayüz):** Yönetim > Kullanıcılar tablosu `admin.js` içinde `PAGE_SIZE = 10` ile sayfalanır. Süzülmüş sonuç 10'dan fazlaysa tablonun altında "‹ Önceki · 1 / 3 · Sonraki ›" çubuğu çıkar; 10 ve altında çıkmaz. Sunucu, Edge Function ve SQL değişmedi (liste zaten istemciye tam gelir).
- **Davranış:** Arama ya da durum filtresi değişince sayfa 1'e döner. 30 sn'lik otomatik yenilemede bulunulan sayfa korunur; kullanıcı azalıp sayfa kalmazsa son sayfaya inilir. Sıralama aynıdır (çevrimiçiler üstte). Kullanıcı sayısı çubukta tekrarlanmaz; tablonun sağ üstündeki özet yeterlidir.
- **Tarih seçici simgesi:** `enhanceDate` (app.js) artık `data-date-icon` özniteliğini okur. Yönetim > Kayıtları gör penceresindeki iki tarih alanı `hi-calendar-02` kullanır. `data-date-input` özniteliği günü değiştirme davranışı da tetiklediği için bu iş için kullanılmaz. Öteki tarih alanlarının simgesi değişmedi.
- **Sürüm kaydı (build 86, 17.12.2026):** `admin.js?v` 27, `app.js?v` 35 (`auth.js` listesinde), `auth.js?v` 82 (`index.html`), `style.css?v` 45, `DIYETISTAN_BUILD` ve `version.json` 86. Ekranda bu yayınla `Sürüm 1.86` görünür.

## 16. Kalori hedefi ve hedef süre kuralı (build 87)

Otomatik günlük kalori önerisinde "hedef süre" artık her hesapta baştan sayılmaz; sabit bir bitiş tarihine göre azalır. Sunucu, SQL, Edge Function ve güvenlik kuralları değişmedi.

- **Veri:** `goals.startDate` (`YYYY-AA-GG`). Bitiş ayrı tutulmaz: `endDate = startDate + round(months × 30,4375)` gün (tek kaynak; takvim ayı değil, gün-sayma modeli. Bitiş takvim ayından en çok 1 gün kayabilir, ekrandaki Bitiş ile Kalan gün tutarlıdır).
- **`Calc.goalDuration(g, asOf)` (storage.js):** süreyle ilgili TÜM mantık burada. Döner: `startDate`, `endDate`, `daysRemaining` (ham; negatif/0 olabilir, ekranda gösterilen sayı budur), `effectiveDays` (yalnızca formülde; 28 gün alt sınırı, tam süreyi aşmaz), `expired` (`daysRemaining <= 0`). `asOf < startDate` ise tam süre. Süreyle ilgili hesabı başka yerde yeniden yazma.
- **`Calc.suggestCalories(p, g, weight, overrideDays)`:** 4. parametre isteğe bağlı. Verilmezse `g.months`'tan hesaplanır; Ayarlar formundaki canlı önizleme bu şekilde (bugünden itibaren varsayımıyla) çalışır ve DEĞİŞTİRİLMEMELİDİR. `Calc.dailyCalorieGoal`, `goalDuration().effectiveDays`'i `overrideDays` olarak geçirir ve `detail.expired`'ı doldurur ("süre doldu" uyarısı buradan okunur).
- **`startDate` ne zaman bugüne gelir (`Calc.nextGoalStartDate`):** yalnızca hedef süre (`months`) ya da hedef türü (`mode`) değişip kaydedilince, ilk kurulumda, eski tarih yok/geçersizse ve "Süreyi bugünden yeniden başlat" ile (`Store.restartGoalDuration`). Hedef kilo, su, elle kalori, tema vb. değişince DEĞİŞMEZ.
- **Migrasyon:** `startDate` olmayan/geçersiz kayıtta açılışta bugün yazılır ve `Store.init` bunu BİR KEZ kalıcı kaydeder (bulut eşitlemesine de gider). Kalıcı kaydedilmezse tarih her gün "bugün" olur ve süre ilerlemez; bu davranışı bozma. Eski yedekler aynı kuralla içe aktarılır. Gelecek tarihli `startDate` olduğu gibi kabul edilir (hesap tam süreyle çalışır).
- **Etkilenmeyenler:** elle kalori, kilo koruma (süre kullanılmaz), su hedefi, kilo tahmini (`FORECAST_DAYS`), sunucu.
- **Arayüz (Ayarlar > Kişisel Hedefler):** "Başlangıç · Bitiş · Kalan: X ay Y gün" satırı (`Calc.splitDays`), süre/tür değişince canlı not ("Bugünden itibaren 8 ay → bitiş ..."), "Süreyi bugünden yeniden başlat" düğmesi (onaylı), süre dolunca "Hedef süren doldu, yeni süre seç." uyarısı.
- **Dışa aktarma:** JSON yeni alanı içerir; CSV'de "Hedef süre (ay)" satırının ardında "Hedef başlangıç tarihi" (ISO) satırı vardır. Yönetim > Kayıtları gör `goals`'ı olduğu gibi geçirir (değişiklik gerekmedi).
- **Sürüm kaydı (build 87):** `storage.js?v` 18, `app.js?v` 37 (`auth.js` listesinde), `auth.js?v` 86 ve `style.css?v` 46 (`index.html`), `DIYETISTAN_BUILD` ve `version.json` 87. Ekranda `Sürüm 1.87` görünür. Son yayın build 86'ya karşı `tools/surum-kontrol.py` TAMAM verdi.

## 17. Arkadaşlar sayfası (build 91)

- Menüde Raporlar ile Ayarlar arasında "Arkadaşlar" (`#friends`). Bölümü ve menü bağlantısını `friends.js` kendisi kurar; `app.js` yalnızca `PAGES.friends` ve `render()` içinde `DiyetistanFriends.render()` çağırır.
- Tablolara doğrudan erişilmez; yalnızca RPC'ler kullanılır: `list_friends_overview`, `send_friend_request`, `respond_friend_request`, `cancel_friend_request`, `remove_friend`. Parametre adları `friends.js` başındaki `ARGS` içindedir.
- Sıra: Gelen istekler (varsa) -> Arkadaş ekle -> Giden istekler (varsa) -> Arkadaşlarım (Çıkar için onay penceresi). Sunucudaki `message` doğrudan gösterilir (`textContent`).
- Simge `hi-user-multiple-02` `sprite.svg`'ye eklendi; yeni simgeyi kullanan yerler `sprite.svg?v=4` kullanır (eski yerler `v=3` kalır, ikisi de çalışır).
- **Sürüm kaydı (build 91):** `friends.js?v` 1 (yeni, `auth.js` listesinde), `app.js?v` 39 (`auth.js` listesinde), `auth.js?v` 90 ve `style.css?v` 47 (`index.html`), `DIYETISTAN_BUILD` ve `version.json` 91.

## 18. Yeni istek göstergesi (build 92)

- Menüde "Arkadaşlar" yanında bekleyen gelen istek sayısı (0 ise gizli, 99'dan fazlaysa `99+`); mobilde menü düğmesinde nokta (menü kapalıyken de görünsün diye).
- Sayı `count_incoming_requests()` ile alınır (`friends.js`): açılışta, 60 sn'de bir (sekme görünürken), sekmeye dönünce ve Arkadaşlar listesi yüklendiğinde. Hata olursa eski sayı kalır. `update.js` zamanlayıcısına dokunulmadı.
- **Sürüm kaydı (build 92):** `friends.js?v` 2 (`auth.js` listesinde), `auth.js?v` 91 ve `style.css?v` 48 (`index.html`), `DIYETISTAN_BUILD` ve `version.json` 92.

## 19. Tur rehberine Arkadaşlar sayfası eklendi (build 93)

- "Menü" grubuna, Raporlar ile Ayarlar adımları arasına `[data-nav="friends"]` hedefli bir adım eklendi.
- Yeni "Arkadaşlar" grubu eklendi (Raporlar ile Ayarlar grupları arasına), `page: "friends"`, 3 adım: sayfa başlığı (`.page-header`), "Arkadaş ekle" kartı (`[data-friend-add]`), "Arkadaşlarım" kartını içeren kap (`.friends-slot:last-of-type`, her zaman DOM'da var).
- Gelen/giden istek kartları koşullu göründüğü için (istek yoksa DOM'da yok) ayrı adım yapılmadı.
- Yalnızca `app.js` içindeki `TOUR_GROUPS` değişti; yeni SQL, RPC ya da tablo yok.
- **Sürüm kaydı (build 93):** `app.js?v` 40 (`auth.js` listesinde), `auth.js?v` 92 (`index.html`), `DIYETISTAN_BUILD` ve `version.json` 93.

## 20. Arkadaşlarım'da ad soyad (build 97)

- Arkadaşlarım satırı: 1. satır **Ad Soyad**, 2. satır `@kullanıcıadı`; "tarihinden beri" kaldırıldı. Ad soyad boşsa yalnızca kullanıcı adı. Liste ad soyada göre (`tr`) sıralanır.
- Ad soyad yalnızca **kabul edilmiş arkadaşlarda** sunucudan gelir (`list_friends_overview` → `friends[].full_name`; gelen/giden isteklerde yoktur). Ad soyad kopyalanmaz, her listelemede `profiles.full_name`'den okunur; gizleme ayarı yoktur (arkadaşlıkla sabit görünür).
- Çıkarma onayında "Ad Soyad (@kullanıcıadı)" yazar. Bilgi notları: gelen istek kartında "Kabul edersen ad soyadın bu kişiye görünür.", Arkadaş ekle kartında "İstek kabul edilirse ad soyadın karşı tarafa görünür."
- **SQL:** yalnızca `list_friends_overview()` yeniden tanımlandı (tablo, politika, yetki değişmedi). Geri alma: `diyetistan-geri-alma-adim-3-ad-soyad.md`.
- **Sürüm kaydı (build 97):** `friends.js?v` 3 (`auth.js` listesinde), `auth.js?v` 95 (`index.html`), `DIYETISTAN_BUILD` ve `version.json` 97.

---

# Yılbaşı ekleri (GEÇİCİ – 15 Ocak civarı tamamen kaldırılacak)

Hepsi `<html class="theme-newyear">` sınıfına bağlıdır. Sınıfı `auth.js` `start()` içinde giriş sonrası ekler (giriş ekranı etkilenmez).
Kaldırırken `YILBASI-BASLA` ... `YILBASI-BITIS` işaretlerini ara.

| Parça | Nerede |
| --- | --- |
| Sınıfı ekleyen kod | `assets/js/auth.js` (YILBASI işaretli blok) ve `buildScripts()` içindeki `snow.js?v=N` |
| CSS | `assets/css/style.css` sonundaki YILBASI bloğu (`.ny-snow`, `.theme-newyear body::after`, `@keyframes ny-glow`) |
| Kar | `assets/js/snow.js` (canvas `.ny-snow` kendini ekler/kaldırır) |
| Işık dizisi | yalnızca CSS: `.theme-newyear body::after` |

**Build 95:** Noel şapkası ve başlık ikonları (ilgili CSS, HTML öğeleri ve sprite sembolleri) kaldırıldı. Geriye yalnızca kar, ışık dizisi ve `theme-newyear` sınıfı kaldı. `style.css?v=50`, `sprite.svg?v=6` (`index.html`). Şapka ve ikonlar istenirse build 94'ün içeriği yeni bir build (96) olarak yayınlanır.

**Build 96:** Kar taneleri düz daire yerine altı kollu kar tanesi şeklinde çizilir (`snow.js?v=2`, `auth.js?v=94`). Sayı, boyut ve düşüş hızı aynı.
