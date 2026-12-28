# Kodifi

Jednoduchý ovládač pre Kodi v prehliadači: **http://kodifi.tv.lordsonly.fans/**

Kratší odkaz, ktorý tam presmeruje: https://lordkosinar.github.io/Kodifi/

Do Kodi netreba nič inštalovať. Stránka sa načíta z internetu a potom sa spája priamo s Kodi vo vašej domácej sieti. Cez internet sa načíta iba stránka a plagáty filmov, ktoré má Kodi v knižnici.

![Ovládač a súbory](screenshot.png)

- **Ovládač:** prehrať, pozastaviť, zastaviť, posun o 30 sekúnd, posuvník, hlasitosť, zvuková stopa, titulky, šípky a OK.
- **Súbory:** prehliadanie zdieľaných priečinkov pridaných v Kodi a mediálnych serverov UPnP/DLNA. Ťuknutím sa súbor prehrá na telke.
- **Doplnky:** video, hudobné a obrázkové doplnky nainštalované v Kodi. Doplnok sa zároveň otvorí na telke, takže sa môže opýtať na prihlásenie alebo hľadaný výraz a text napíšete na mobile. Kým hrá film, prehliadanie doplnkov ho neprekryje.

## Prvé pripojenie

1. V Kodi zapnite *Settings → Services → Control → Allow remote control from applications on other systems*.
2. Na zariadení v rovnakej sieti otvorte Kodifi v Safari.
3. Stlačte **Nájsť Kodi v sieti** a ak sa prehliadač opýta, povoľte prístup k miestnej sieti. Zo zoznamu vyberte zariadenie. Ak sa Kodi nenájde, zadajte jeho adresu.

Kodifi si zariadenie zapamätá. Na iné prejdete cez Odpojiť sa z relácie v nastaveniach. Svetlý alebo tmavý vzhľad sa prepína v nastaveniach vpravo hore. Na mobile si stránku môžete pridať na plochu.

## Čo treba vedieť

- Funguje v Safari na iPhone, iPade a Macu. Kodi v sieti nešifruje spojenie a Safari k nemu pustí len stránku s `http://`. Chrome to má naopak, preto v ňom z tejto adresy nejde.
- Adresa má zámerne o úroveň viac: bezplatný certifikát Cloudflare pokrýva len `*.lordsonly.fans`, takže na https neodpovedá a iPhone ikonu z plochy neprepne na https. Na doméne preto nezapínajte Always Use HTTPS ani HSTS.
- Adresa je v súbore `docs/CNAME` a v Cloudflare ako CNAME záznam na `lordkosinar.github.io` (Proxied).
- Kodi sprístupní na diaľku iba priečinky, ktoré má pridané ako zdroj (*Videos → Files → Add videos…*).
- Nastavenie z kroku 1 dovolí ovládať Kodi komukoľvek vo vašej sieti bez hesla. Port 9090 preto neotvárajte do internetu.

## Vývoj

Stránka je v priečinku `docs` a nemá žiadny build.

```sh
npm install
npm start       # napodobenina Kodi, http://localhost:9090, adresa „localhost“
npm test        # testy v prehliadači Chrome
```

