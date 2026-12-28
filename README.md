# Kodifi

Jednoduchý ovládač pre Kodi v prehliadači: **http://kodifi-ovladac-pre-kodi-na-iphone-bez-https.185-199-108-153.sslip.io/**

Kratší odkaz, ktorý tam presmeruje: https://lordkosinar.github.io/Kodifi/

Do Kodi netreba nič inštalovať. Stránka sa načíta z internetu a potom sa spája priamo s Kodi vo vašej domácej sieti. Žiadne údaje cez internet nejdú.

![Ovládač a súbory](screenshot.png)

- **Ovládač:** prehrať, pozastaviť, zastaviť, posun o 30 sekúnd, posuvník, hlasitosť, zvuková stopa, titulky, šípky a OK.
- **Súbory:** prehliadanie zdieľaných priečinkov pridaných v Kodi a mediálnych serverov UPnP/DLNA. Ťuknutím sa súbor prehrá na telke.

## Prvé pripojenie

1. V Kodi zapnite *Settings → Services → Control → Allow remote control from applications on other systems*.
2. Na zariadení v rovnakej sieti otvorte Kodifi v Safari.
3. Stlačte **Nájsť Kodi v sieti** a ak sa prehliadač opýta, povoľte prístup k miestnej sieti. Ak sa Kodi nenájde, zadajte jeho adresu.

Kodifi si adresu zapamätá. Na mobile si stránku môžete pridať na plochu.

## Čo treba vedieť

- Funguje v Safari na iPhone, iPade a Macu. Kodi v sieti nešifruje spojenie a Safari k nemu pustí len stránku s `http://`. Chrome to má naopak, preto v ňom z tejto adresy nejde.
- Adresa je zámerne dlhšia než 63 znakov: GitHub pre takú nevytvorí https certifikát, a iPhone tak ikonu z plochy neprepne na https.
- Adresu prekladá verejná služba sslip.io. Vlastná doména sa nastaví v súbore `docs/CNAME`.
- Kodi sprístupní na diaľku iba priečinky, ktoré má pridané ako zdroj (*Videos → Files → Add videos…*).
- Nastavenie z kroku 1 dovolí ovládať Kodi komukoľvek vo vašej sieti bez hesla. Port 9090 preto neotvárajte do internetu.

## Vývoj

Stránka je v priečinku `docs` a nemá žiadny build.

```sh
npm install
npm start       # napodobenina Kodi, http://localhost:9090, adresa „localhost“
npm test        # testy v prehliadači Chrome
```

Písmo Instrument Sans má licenciu [OFL](docs/fonts/OFL.txt).
