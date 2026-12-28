# Kodifi

Jednoduchý ovládač pre Kodi v prehliadači:

- iPhone, iPad a Safari: **http://kodifi.185-199-108-153.sslip.io/**
- Chrome na počítači a Androide: **https://kodifi.185-199-108-153.sslip.io/**

Do Kodi netreba nič inštalovať. Stránka sa načíta z internetu a potom sa spája priamo s Kodi vo vašej domácej sieti. Žiadne údaje cez internet nejdú.

![Ovládač a súbory](screenshot.png)

- **Ovládač:** prehrať, pozastaviť, zastaviť, posun o 30 sekúnd, posuvník, hlasitosť, zvuková stopa, titulky, šípky a OK.
- **Súbory:** prehliadanie zdieľaných priečinkov pridaných v Kodi a mediálnych serverov UPnP/DLNA. Ťuknutím sa súbor prehrá na telke.

## Prvé pripojenie

1. V Kodi zapnite *Settings → Services → Control → Allow remote control from applications on other systems*.
2. Na zariadení v rovnakej sieti otvorte Kodifi na adrese pre váš prehliadač.
3. Stlačte **Nájsť Kodi v sieti** a ak sa prehliadač opýta, povoľte prístup k miestnej sieti. Ak sa Kodi nenájde, zadajte jeho adresu.

Kodifi si adresu zapamätá. Ak ho otvoríte na adrese, z ktorej to váš prehliadač nedovolí, prepne sa na správnu. Na mobile si stránku môžete pridať na plochu.

## Čo treba vedieť

- Safari pustí k zariadeniam v domácej sieti len stránku s `http://`, Chrome len s `https://`. Preto sú adresy dve.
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
