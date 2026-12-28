# Kodifi

Jednoduchý webový ovládač pre Kodi. Beží priamo v Kodi ako doplnok, takže netreba ďalší server ani aplikáciu v telefóne. Otvoríte ho v prehliadači na mobile alebo počítači v rovnakej sieti.

![Ovládač a súbory](docs/kodifi.png)

- **Ovládač:** šípky, OK, späť, domov, ponuka, prehrávanie, posun, hlasitosť, zvuková stopa a titulky.
- **Súbory:** prehliadanie zdieľaných priečinkov pridaných v Kodi a mediálnych serverov UPnP/DLNA. Ťuknutím sa súbor prehrá na Kodi.

## Inštalácia

Názvy v nastaveniach sú z anglickej verzie Kodi.

1. Stiahnite [webinterface.kodifi-0.1.0.zip](dist/webinterface.kodifi-0.1.0.zip) a uložte ho tam, kam sa Kodi dostane, napríklad na zdieľaný disk alebo USB kľúč. Zip nerozbaľujte.
2. V Kodi zapnite *Settings → System → Add-ons → Unknown sources*.
3. V *Settings → Add-ons → Install from zip file* vyberte stiahnutý súbor.
4. V *Settings → Services → Control*:
   - nastavte meno a heslo,
   - zapnite *Allow remote control via HTTP*,
   - v položke *Web interface* vyberte **Kodifi**.
5. V prehliadači otvorte `http://IP-ADRESA-KODI:8080` a prihláste sa. Adresu nájdete v Kodi v *Settings → System information*, port v kroku 4.

Na mobile si stránku môžete pridať na plochu.

## Čo sa zobrazí v súboroch

Kodi sprístupní na diaľku iba priečinky, ktoré má pridané ako zdroj (napríklad *Videos → Files → Add videos…*). Ak zdieľaný priečinok chýba, pridajte ho najprv tam.

Spojenie je nešifrované HTTP. Používajte ho len v domácej sieti a port neotvárajte do internetu.

## Vývoj

```sh
npm install
npm start       # napodobenina Kodi na http://localhost:8080
npm test        # testy v prehliadači Chrome
npm run build   # vytvorí zip v dist/
```

Verzia sa mení v `webinterface.kodifi/addon.xml`. Písmo Instrument Sans má licenciu [OFL](webinterface.kodifi/fonts/OFL.txt).
