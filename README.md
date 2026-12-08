# Diyetistan

Vanilla JS + Supabase ile yazılmış, Türkçe arayüzlü beslenme/kilo takip uygulaması. GitHub Pages üzerinden yayınlanır
(https://okanefe0101.github.io/diyetistan/). Depo herkese açıktır: **depoya `.env`, gizli anahtar ya da `service_role` anahtarı yüklenmez.**

## Klasör yapısı

| Yol | Ne işe yarar |
| --- | --- |
| `index.html` | Tek sayfa. Sürüm sayısı (`DIYETISTAN_BUILD`), CSS ve ilk script satırları burada. |
| `version.json` | Sunucudaki yayın numarası (`build`). Kullanıcıların cihazı buna bakar. |
| `assets/css/` | `reset.css`, `style.css`, `auth.css` |
| `assets/js/` | `update.js`, `config.js`, `auth.js`, `sidebar.js` (index.html yükler); `storage.js`, `database.js`, `charts.js`, `admin.js`, `app.js`, `notifications.js`, `presence.js` (auth.js yükler) |
| `supabase/functions/` | Edge Function kaynakları |
| `manifest.json`, `assets/icons`, `assets/logo` | Ana ekrana ekleme, simgeler |

---

# !!! SÜRÜM KURALI – HER DEĞİŞİKLİKTE UYGULANIR, ATLANMAZ !!!

Bu bölüm projenin en önemli kuralıdır. Kural atlanırsa kullanıcılar yeni sürümü **hiç görmez** ve hata da vermez; yayın
yapılmış gibi görünür ama ekranda eski kod çalışır. 08.12.2026'da bu yüzden iki kez güncelleme kullanıcıya ulaşmadı.

## 1. Neden bu kural var?

- Uygulama ana ekrana eklenince (özellikle iPhone) sayfayı yenilemenin yolu yoktur.
- Tarayıcı dosyaları önbellekte tutar. Dosya adının sonundaki `?v=N` numarası değişmezse tarayıcı **eski dosyayı kullanmaya devam eder**.
- Kullanıcı yeni sürüme yalnızca **"Yeni sürüm hazır" penceresinden** geçer. Bu pencereyi `assets/js/update.js` gösterir.

## 2. "Yeni sürüm hazır" penceresi ne zaman çıkar?

Yalnızca şu durumda çıkar:

> sunucudaki `version.json` içindeki **`build`** sayısı, kullanıcının açık olan sayfasındaki **`DIYETISTAN_BUILD`** sayısından **büyükse**.

Sonuçları:

- Build sayısı artmazsa pencere **çıkmaz**, dosyalar değişmiş olsa bile.
- **Aynı build ile ikinci kez yayın yapılırsa**, o build'i zaten açmış olan cihazlarda pencere çıkmaz. Düzeltme yayını da yeni bir build gerektirir.
- Pencere çıktıktan sonra bile yeni kod ancak dosyaların `?v=N` numaraları arttıysa gelir (aşağıdaki zincire bak).

## 2.1. Mobil webview / ana ekran uygulaması: modal KENDİLİĞİNDEN açılmalı

Bu uygulama mobilde webview (ana ekrana eklenmiş uygulama) olarak kullanılır ve **orada sayfa yenileme yolu yoktur**.
Bu yüzden tasarım şudur: yayın tamamlanır tamamlanmaz, kullanıcı uygulamadaysa **"Yeni sürüm hazır" penceresi kendiliğinden açılır**;
kullanıcı "Yenile"ye basarak güncellemeyi alır. Kullanıcının bir şey yapmasını (uygulamayı kapatmak, sekme değiştirmek) beklemeyiz.

Bunu sağlayan şey `assets/js/update.js` içindeki **zamanlayıcıdır**:

- Uygulama öndeyken her **20 saniyede** (`INTERVAL`) `version.json` kontrol edilir. Dosya birkaç bayttır, maliyeti önemsizdir.
- "Öne gelme", "odak" ve "ekrana dokunma" olayları yalnızca **yedektir**. Webview'de bu olaylar güvenilir tetiklenmez
  (iPhone uygulamayı dondurabilir, olay hiç gelmeyebilir). Asıl güvence zamanlayıcıdır.
- **`INTERVAL`, `MIN_GAP`, `INTERACTION_GAP` değerleri büyütülmez** (dakikalar mertebesine çıkarılırsa modal gecikir ve bu proje için
  amaç bozulur). Yeni bir özellik eklerken bu zamanlayıcıyı durdurma ya da yavaşlatma.
- Beklenen gecikme: GitHub Pages'in push sonrası siteyi yayınlaması (genelde 1-3 dk, bizim elimizde değil) **+ en çok yaklaşık 20 sn**.
- Sayfayı kendisi yenileyen ya da uygulamayı baştan açan kullanıcı zaten yeni `index.html`'i alır; ona modal çıkmaz, çünkü sayfa ile sunucu
  aynı build'dedir. Bu normaldir.
- Modal'ın çıkmadığı bir durumda önce `version.json`'ı tarayıcıdan aç ve `build` sayısına bak (bölüm 8).

**Teşhis yazısı:** `update.js` içindeki `SHOW_STATUS = true` iken sol altta küçük bir yazı görünür: `Sürüm N · sunucu M · saat ✓`.
N sayfanın build'i, M sunucudan okunan build'dir, `✓/✗` son kontrolün başarısını gösterir. Test bitince `false` yapılır
(bu da bir değişikliktir: `update.js?v` ve build artırılır).

## 3. Sürüm zinciri

Tarayıcı dosyaları şu sırayla yükler. **Zincirin her halkası değişirse kendi numarası da artmalıdır.**

```
index.html
 ├─ DIYETISTAN_BUILD        (index.html içinde, ör. window.DIYETISTAN_BUILD = 22)
 ├─ assets/css/*.css?v=N    (index.html içindeki <link> satırları)
 ├─ assets/js/update.js?v=N
 ├─ assets/js/config.js?v=N
 ├─ assets/js/sidebar.js?v=N
 └─ assets/js/auth.js?v=N   (index.html içindeki <script> satırı)
      └─ buildScripts() listesi (auth.js içinde):
           storage.js?v=N, database.js?v=N, charts.js?v=N,
           admin.js?v=N (yalnızca admin), app.js?v=N,
           notifications.js?v=N, presence.js?v=N

version.json  →  { "build": N }   (DIYETISTAN_BUILD ile AYNI olmalı)
```

**En sık unutulan halka:** `app.js`, `charts.js` gibi dosyalardan biri değişince `auth.js` içindeki listede onun numarası
artırılır. Ama bu, `auth.js` dosyasının **kendisini** de değiştirir. O zaman `index.html` içindeki `auth.js?v=N` de
artırılmalıdır. Artırılmazsa tarayıcı eski `auth.js`'i önbellekten alır, eski listeyi çalıştırır, yeni `app.js` hiç yüklenmez.

## 4. Hangi değişiklikte neyi artıracağım?

| Değişen dosya | Artırılacaklar |
| --- | --- |
| `assets/css/style.css` (ya da `reset.css`, `auth.css`) | `index.html` içindeki ilgili `?v` + **build** |
| `assets/js/app.js` (ya da `storage.js`, `database.js`, `charts.js`, `admin.js`, `notifications.js`, `presence.js`) | `auth.js` içindeki listede ilgili `?v` **+ `index.html` içindeki `auth.js?v`** + **build** |
| `assets/js/auth.js` | `index.html` içindeki `auth.js?v` + **build** |
| `assets/js/update.js`, `config.js`, `sidebar.js` | `index.html` içindeki ilgili `?v` + **build** |
| `index.html` ya da `manifest.json` | **build** |
| `version.json` | Yalnızca build'in kendisi (aşağıya bak) |

"**build**" demek: `index.html` içindeki `DIYETISTAN_BUILD` **ve** `version.json` içindeki `build`, ikisi de **aynı sayıya** artar
(son yayındakinden en az 1 büyük).

Yalnızca yorum satırı değişse bile dosya değişmiş sayılır; yukarıdaki tablo geçerlidir.

**İstisna:** Tarayıcının hiç yüklemediği dosyalar (`README.md`, `supabase/` altındaki kaynaklar) kullanıcı tarafını etkilemez; bunlar için
build artırılmaz.

## 5. Adım adım yayın

1. Değişikliği yap.
2. Yukarıdaki tabloya göre değişen her dosyanın `?v=N` numarasını 1 artır (zincirdeki `auth.js` halkası dahil).
3. `DIYETISTAN_BUILD` (index.html) ve `version.json` içindeki `build` sayısını **aynı** yeni sayıya getir.
4. Aşağıdaki kontrol listesini işaretle.
5. Commit + push. GitHub Pages'in dağıtımını bekle (birkaç dakika sürebilir).
6. **Yayından sonra doğrula** (bölüm 7).

## 6. Yayından önce zorunlu kontrol listesi

- [ ] İçeriği değişen her dosyanın `?v=N` numarası arttı mı? (`index.html`'de görünenler **ve** `auth.js` listesindekiler)
- [ ] `auth.js` değiştiyse `index.html` içindeki `auth.js?v=N` de arttı mı?
- [ ] `DIYETISTAN_BUILD`, son yayındakinden **büyük** mü?
- [ ] `version.json` `build` ile `DIYETISTAN_BUILD` **aynı** mı?
- [ ] Aynı build ile ikinci kez yayın yapmıyorum, değil mi? (Düzeltme de yeni build ister.)
- [ ] Değişen tüm dosyalar commit'e dahil mi? (Yalnızca `index.html` ya da yalnızca `app.js` yüklenip diğerleri unutulursa zincir kopar.)

## 7. Yayından sonra doğrulama

1. Tarayıcıda `https://okanefe0101.github.io/diyetistan/version.json` aç. Beklenen: yeni build sayısı.
   - Eski sayı görünüyorsa Pages henüz dağıtmamış ya da push eksik; bekle ya da kontrol et.
2. Uygulama eski sürümde açıkken öne getir. Beklenen: "Yeni sürüm hazır" penceresi (en geç birkaç dakika içinde).
3. "Yenile"ye bas. Beklenen: yeni arayüz.

## 8. Sorun giderme

| Belirti | Büyük olasılıkla sebep | Çözüm |
| --- | --- | --- |
| Pencere çıkmıyor, `version.json` eski build'i gösteriyor | Yayın tamamlanmadı ya da push eksik | Dağıtımı bekle, dosyaların gerçekten yüklendiğini kontrol et |
| Pencere çıkmıyor, `version.json` yeni build'i gösteriyor, ama cihazda zaten o build açık | Aynı build ile ikinci yayın | Build'i 1 daha artırıp yeniden yayınla |
| Pencere çıktı, "Yenile"den sonra yine **eski ekran** | `auth.js?v` (ya da başka `?v`) artırılmadı, önbellekteki eski dosya kullanılıyor | Zincirdeki unutulan `?v`'yi artır + build artır |
| "Güncelleme tamamlanamadı" | Sayfa önbelleği henüz tazelenmedi | Birkaç dakika sonra "Tekrar dene" |

## 9. Geri alma

- Önceki commit'e dön (`git revert`) ya da değişen dosyaları eski halleriyle yeniden yükle.
- Geri aldığın yayını da **yeni, daha yüksek bir build** ile yayınla. Build sayısını **düşürme**: yeni sürümü açmış cihazlar eski build'i
  "güncel" sanıp pencere göstermez ve yeni sürümde takılı kalır.

## 10. Yapay zeka (Claude vb.) ile çalışırken

- Bu bölümü her oturumun başında oku ve her değişiklikten sonra kontrol listesini **çalıştır**, sonra teslim et.
- Paketi/dosyaları teslim etmeden önce son yayınla karşılaştır: değişen her dosyanın `?v` numarası arttı mı, build arttı mı, iki build eşit mi.
- Sürüm sayıları aynı bilgiyi birçok yerde tekrar eder (`index.html` ×2 satır grubu, `auth.js` listesi, `version.json`); tek bir yeri düzeltmek yetmez.
- Bu kuralla çelişen bir istek gelirse önce sor.
