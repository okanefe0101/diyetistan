#!/usr/bin/env python3
"""
Diyetistan sürüm kontrolü (SALT OKUNUR: hiçbir dosyayı değiştirmez, ağa bağlanmaz).

Kullanım:
    python3 tools/surum-kontrol.py <YENİ_KLASÖR> <SON_YAYINLANAN_KLASÖR>

  YENİ_KLASÖR            : Yayınlamak üzere olduğun proje klasörü (index.html'in bulunduğu klasör).
  SON_YAYINLANAN_KLASÖR  : Şu an yayında olan sürümün kopyası (önceki zip ya da önceki commit'in dışa aktarımı).
                           Git ile:  mkdir son && git archive HEAD | tar -x -C son

Neyi denetler (README.md "SÜRÜM KURALI" bölümünün otomatik hali):
  1. İçeriği değişen her dosyanın ?v=N numarası (index.html'dekiler ve auth.js içindeki buildScripts listesindekiler) arttı mı?
  2. Tarayıcıya yüklenen herhangi bir dosya değiştiyse DIYETISTAN_BUILD son yayındakinden BÜYÜK mü?
  3. index.html'deki DIYETISTAN_BUILD ile version.json "build" AYNI mı?
  4. update.js: INTERVAL çok büyütülmemiş mi? (webview'de modal'ın otomatik açılması zamanlayıcıya bağlı)
  5. Uyarı: update.js içinde SHOW_STATUS = true (teşhis yazısı) açık mı?

Çıkış kodu: 0 = TAMAM, 1 = HATA var (yayınlama).
README.md, tools/ ve supabase/ tarayıcıya yüklenmediği için build artırmayı gerektirmez.
"""
import hashlib
import json
import os
import re
import sys

EXEMPT = ("README.md", "tools/", "supabase/")


def rd(root, p):
    return open(os.path.join(root, p), encoding="utf-8").read()


def md5(root, p):
    f = os.path.join(root, p)
    return hashlib.md5(open(f, "rb").read()).hexdigest() if os.path.exists(f) else None


def versions(root):
    d = {}
    for m in re.finditer(r'(?:src|href)="(assets/[^"?]+)\?v=(\d+)"', rd(root, "index.html")):
        d[m.group(1)] = int(m.group(2))
    for m in re.finditer(r'"(assets/js/[^"?]+)\?v=(\d+)"', rd(root, "assets/js/auth.js")):
        d[m.group(1)] = int(m.group(2))
    return d


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    new, old = sys.argv[1], sys.argv[2]
    errors, warnings = [], []

    files = set()
    for r in (new, old):
        for dp, _, fs in os.walk(r):
            for f in fs:
                files.add(os.path.relpath(os.path.join(dp, f), r).replace(os.sep, "/"))
    changed = sorted(f for f in files if md5(new, f) != md5(old, f))
    served = [f for f in changed if not f.startswith(EXEMPT)]

    vn, vo = versions(new), versions(old)
    for f, v in vn.items():
        if md5(new, f) != md5(old, f) and v <= vo.get(f, 0):
            errors.append(f"{f}: içerik değişti ama ?v artmadı ({vo.get(f)} -> {v})")
    # auth.js zinciri: auth.js listesindeki bir numara arttıysa auth.js değişmiştir; index.html'deki auth.js?v de artmalı (yukarıdaki döngü bunu yakalar)

    bn = int(re.search(r"DIYETISTAN_BUILD\s*=\s*(\d+)", rd(new, "index.html")).group(1))
    bo = int(re.search(r"DIYETISTAN_BUILD\s*=\s*(\d+)", rd(old, "index.html")).group(1))
    bj = int(json.loads(rd(new, "version.json"))["build"])
    if bn != bj:
        errors.append(f"index.html build ({bn}) != version.json build ({bj})")
    if served and bn <= bo:
        errors.append(f"tarayıcıya yüklenen dosya değişti ama build artmadı ({bo} -> {bn})")

    u = rd(new, "assets/js/update.js")
    m = re.search(r"var INTERVAL\s*=\s*([\d\s*]+?);", u)
    if m:
        ms = eval(m.group(1), {"__builtins__": {}})  # yalnızca sayı ve * içerir (regex ile sınırlı)
        if ms > 60 * 1000:
            errors.append(f"update.js INTERVAL {ms // 1000} sn: en çok 60 sn olmalı (webview'de modal otomatik açılmalı)")
    else:
        errors.append("update.js içinde INTERVAL bulunamadı")
    if re.search(r"var SHOW_STATUS\s*=\s*true", u):
        warnings.append("update.js SHOW_STATUS = true (teşhis yazısı AÇIK). Normal yayında false olmalı.")

    print("değişen dosyalar:", ", ".join(changed) or "(yok)")
    print(f"build: {bo} -> {bn}")
    for w in warnings:
        print("UYARI:", w)
    if errors:
        print("HATA – YAYINLAMA:")
        for e in errors:
            print("  -", e)
        return 1
    print("TAMAM")
    return 0


if __name__ == "__main__":
    sys.exit(main())
