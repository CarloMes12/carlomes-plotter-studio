# Carlo.Mes Plotter Studio

Sito statico per Arduino UNO R3 via USB (Chrome/Edge desktop, Web Serial, HTTPS).

## Pubblicazione
In GitHub: Settings → Pages → Build and deployment → Deploy from a branch → main / (root) → Save.
URL previsto: https://carlomes12.github.io/carlomes-plotter-studio/

## Primo utilizzo
1. Scarica Plotter/Plotter.ino dalla pagina iniziale, aprilo in Arduino IDE e seleziona Arduino Uno. Installa Adafruit NeoPixel, Servo se necessario. Carica lo sketch.
2. Verifica fisicamente pinout CNC Shield, alimentazione, direzioni dei motori e microswitch normalmente aperti verso GND. WS2812B: A5, 5 V esterni, massa comune. Non alimentare LED o motori dalla porta USB. Non eseguire HOME prima dei controlli fisici.
3. Chiudi il monitor seriale e apri il sito. Connetti Arduino. Non parte alcun movimento automatico.
4. Apri Calibrazione motori e controlla i finecorsa (Leggi configurazione); imposta inversioni se necessarie. Esegui HOME solo con macchina verificata. Lo zero logico è il rilascio del microswitch con un piccolo margine dopo la seconda ricerca.
5. Con penna sollevata, prova posizioni assolute in passi (massimo 1000 passi per spostamento). Procedi con incrementi piccoli, osservando sempre il carrello: non esiste un finecorsa automatico sul lato opposto. Fermati prima del limite fisico, salva la corsa raggiunta e ripeti per l'altro asse.
6. La EEPROM conserva i due limiti. Il firmware controlla i passi, il sito li scala sul foglio nominale X 200 × Y 280 mm (guide meccaniche 250 × 350 mm). Le dimensioni nominali non sono una misura automatica della macchina. Verificare che i limiti in passi memorizzati corrispondano alla corsa effettiva 200 × 280 mm; se precedente o diversa, ricollaudare e ricalibrare prima di avviare.
7. Carica PNG/JPEG, posiziona, conferma. La modalità multicolore seleziona fino a quattro colori reali dalla tavolozza dei 12 Sharpie Fine; le immagini in scala di grigi usano il nero. Il numero di penne dipende dalle tinte significative effettivamente individuate; la palette non è modificabile. Il tipo di disegno è sempre contorni e riempimenti. I contorni sono ricavati a 7 campioni/mm, interpolati e semplificati geometricamente. La compensazione della punta sposta i contorni verso l’interno e usa linee centrali nei dettagli più sottili; il risultato fisico dipende dallo spessore effettivo del tratto. Nei riempimenti, passo 0,30 mm; tratto simulato 0,60 mm, da verificare su carta con il pennarello fisico. Preview fisica = rettangolo con penna alta. Avvia un disegno solo dopo il collaudo senza penna. Cambia il pennarello quando richiesto. 

Servo: modificare SERVO_UP (0°) e SERVO_DOWN (90°) nel firmware.
LED: 50 WS2812B, A5. Respiro rosso offline, arancio collegato, giallo durante lavoro, verde per 30 s al termine. Il firmware usa heartbeat USB per fermarsi se perde i messaggi; il software non sostituisce un arresto fisico. 
La conversione delle immagini è raster approssimata, non un riproduttore professionale di fotografie. I percorsi si elaborano nel browser senza server.
**Verifica necessaria:** questo codice non è stato compilato né collaudato su hardware reale nel presente aggiornamento.



## Progetti, avanzamento e ripetizione
- **Salva progetto** scarica un file .cmesplotter con il PNG/JPEG originale, posizione, dimensione, rotazione, ritaglio e modalità colore. **Apri progetto** ripristina tali dati; confermare il disegno per rigenerare i tracciati. Non salva né modifica la calibrazione di Arduino.
- L'ordine dei percorsi viene ottimizzato separatamente per ogni pennarello, scegliendo gli estremi vicini e invertendo i percorsi quando utile. Il percorso originale rimane il riferimento se non si riduce la distanza a penna alta.
- Durante il disegno, i tratti completati sono sovrapposti all'anteprima attenuata; il cursore indica l'ultima posizione confermata dal firmware. Non è un sensore di posizione indipendente né una verifica dell'inchiostro.
- Il tempo rimanente è una stima adattata alle durate dei comandi confermati, esclude HOME e attesa del cambio pennarello. Dopo pausa, il lavoro riprende solo su comando dell'operatore.
- Ripeti disegno è disponibile dopo completamento, finché il progetto non viene modificato; ogni lavoro fisico richiede conferma e HOME.
- In demo, Simula disegno mostra un'esecuzione accelerata senza comunicazione Arduino; è possibile provare pausa, ripresa, arresto, ripetizione e notifiche sonore. Il suono si può attivare/disattivare e provare dall'editor.
