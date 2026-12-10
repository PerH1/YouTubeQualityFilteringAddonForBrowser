# YouTube Quality Filter

Ett Chrome-tillägg med Manifest V3 och svenskt gränssnitt. Kanalfilter, Shorts och kvalitetspoäng körs lokalt och fungerar direkt utan konto, API-nyckel eller server.

## Installera i Chrome

1. Öppna `chrome://extensions` och slå på **Utvecklarläge**.
2. Välj **Läs in okomprimerat tillägg** och välj `C:\AI\YouTubeQualityFilter`. Om du använder ZIP-filen väljer du mappen där du packat upp den. `manifest.json` ska ligga direkt i mappen.
3. Ladda om öppna YouTube-flikar. Nåla vid behov fast **YouTube Quality Filter** från tilläggsmenyn.
4. Öppna tilläggets kontrollpanel. På videokortet öppnar **Kvalitet** bedömningen och kanalåtgärderna. På en redan öppnad videosida finns knappen vid videons metadata.

## Kanalfilter och poäng

Under **Videor per rad på startsidan** kan du välja 2–10 kort, **Automatiskt** (upp till åtta kort beroende på fönsterbredd) eller **YouTubes standard**.

Svartlistan har företräde. Den jämför exakta kanalnamn efter normalisering, identifierade @handles och kanal-ID. För att ta bort en standardblockering, ta bort alla rader som identifierar den kanalen. Kopiera gärna kanalens URL från YouTube när du lägger till egna regler. Vitlistan använder kanal-ID eller kanalvägar, och en grön diamant visar matchningen. Tillgängliga vitlistade kort kan flyttas upp inom den del av startflödet där YouTube stöder visuell omordning.

Poängen är en preliminär uppskattning på 0–100. 80–100 betyder hög trovärdighet, 60–79 normal kvalitet, 40–59 osäker kvalitet, 20–39 misstänkt låg kvalitet och 0–19 mycket låg kvalitet. Dialogen visar signaler och säkerhetsnivå. Det lokala videofiltret kräver flera signaler och en poäng under vald nivå. Antal och tempo för likartade uppladdningar bedöms utifrån kort som tillägget har sett, inklusive kort som laddas när du rullar.

Med **Filtrera AI-bedömda kanaler och skräpmönster** aktiverat sparas ett kanalbetyg när Ollama ger en video minst 70 i risk eller hittar en uttrycklig uppgift i rubriken eller beskrivningen att videon skapades med AI. Tillägget använder kanalens ID eller @handle för att ge kanalens videokort samma låga betyg och dölja dem i flödet. **Visa filtrerade i 10 minuter** låter dig öppna bedömningen och länken till videon som låg till grund för betyget. Lägg till kanalen på vitlistan om bedömningen blev fel. Svartlistan, Shorts-regeln och källgranskade felaktigheter gäller även vitlistade kanaler.

**Visa filtrerade i 10 minuter** visar tillfälligt sådant som dolts av kvalitets-, fakta- och Shortsreglerna. Svartlistade kanaler förblir dolda. En dold Short i Shorts-spelaren pausas, med möjlighet att gå vidare. Ett videokort som saknar kanalmetadata kan visas tills ett uppslag på YouTube identifierar kanalen. Redan öppnade vanliga videor kan granskas i metadataområdet och filtreringen gäller deras videokort i flödena.

### Kanalidentiteter

Kanal-ID har kontrollerats för [SVT](https://www.youtube.com/channel/UCG-Et3jfinzlQql4uEYjAVw), [SVT Nyhetskoll](https://www.youtube.com/channel/UCAKwqVkGkGvvCpx5sLxh5tA), [TV4](https://www.youtube.com/channel/UCyRDvl5au7MCMmu6iFUHAPw), [TV4 Nyheterna](https://www.youtube.com/channel/UCvKaCKM0F5NE8K88bKcyklQ), [Nyhetsmorgon](https://www.youtube.com/channel/UCORLbI_fwmG7hxurck_WmIg), [Aftonbladet](https://www.youtube.com/channel/UC7QxZdogxV1gloaOBO02wiw) och [Dagens Nyheter](https://www.youtube.com/channel/UCJXfbDrhFskU3ImODCaWr1A). SVT Nyheter, SVT Sport, SVT Play och TV4 Play finns som namnregler. Där egen identitet saknas kan videorna också omfattas av huvudkanalens regler.

## Ollama

1. Starta Ollama och installera en lokal modell om listan är tom. `ollama pull qwen2.5:0.5b` installerar den lilla testmodellen. Välj gärna en bättre lokal modell om du vill ha mer tillförlitliga textbedömningar och den får plats i grafikminnet.
2. Öppna **Lokal AI med Ollama**, slå på analys, godkänn åtkomsten till loopback och välj en modell.
3. Om modellistan laddas men analysen ger HTTP 403, kopiera det exakta tilläggsursprunget från kontrollpanelen. Starta en Ollama-instans med enbart den adressen som extra ursprung. Avsluta först den Ollama-instans som redan lyssnar på samma adress.

```powershell
$env:OLLAMA_HOST = '127.0.0.1:11434'
$env:OLLAMA_NO_CLOUD = '1'
$env:OLLAMA_ORIGINS = 'chrome-extension://DITT_TILLÄGGS_ID'
ollama serve
```

Variablerna ovan gäller processen som startas från det PowerShell-fönstret. Använd inte jokertecken för ursprunget, wildcard-bindning, portvidarebefordran eller externa tunnlar. [Ollamas serverinställningar](https://docs.ollama.com/faq)

Analysen använder rubrik, tillgänglig beskrivning och upp till 5 000 tecken av YouTubes transkription när den redan finns i den öppna videons sida. Öppna **Visa transkription** på YouTube och välj sedan **Analysera med Ollama** för att inkludera den. Underlaget kan vara begränsat om YouTube inte lämnar ut beskrivning eller transkription. Analysen undersöker text och bearbetar inte ljud, bildrutor eller miniatyrbilder. Den kan flagga möjliga fabriceringar och motsägelser, som behöver granskas separat.

Ollama kör högst en analys åt gången per Chrome-profil. Automatiska analyser begränsas till synliga kort, högst fyra försök per sidnavigation och minst tolv sekunder mellan försök. Resultat lagras med video-ID, modell och en hash av textunderlaget i upp till 14 dagar för återanvändning. När du klickar på **Analysera med Ollama** visas om resultatet redan fanns sparat eller hur lång tid den nya körningen tog. Cache kan innehålla korta citat och motiveringar. Ändrad transkription eller annan modell kan ge en ny analys.

## Faktakontroll

Aktivera **Faktakontroll** i kontrollpanelen och öppna **Kvalitet** på en video. Markera ett konkret påstående. Textheuristiken och Ollama kan föreslå formuleringar från underlaget. Välj **Markera osäkert** om bevisen är otillräckliga. När du har granskat att videon faktiskt gör påståendet och att en publicerad källa visar att det är fel i samma sammanhang, spara påståendet och källans HTTPS-länk med **Bekräfta källgranskad felaktighet**. Videons kort blockeras med motsvarande inställning påslagen. En sparad bedömning kan tas bort via dialogen efter tillfällig visning eller från den öppna videosidan.

**Google Fact Check** är en valfri sökmodul. Aktivera Fact Check Tools API i ett Google Cloud-projekt, skapa en nyckel begränsad till det API:t och anslut den i kontrollpanelen. Tryck sedan på **Sök publicerade faktagranskningar** i videodialogen. Tjänsten kan ge relaterade träffar med utgivare, länk och källans omdöme. Kontrollera själv utgivarens underlag och att sammanhanget överensstämmer. Träffar och Ollama-bedömningar ändrar aldrig faktastatus automatiskt. [Google Fact Check Tools API](https://developers.google.com/fact-check/tools/api/reference/rest/v1alpha1/claims/search)

## Lagring och behörigheter

Tillägget loggar upp till 2 500 faktiskt dolda videor med video-ID, tillgänglig kanalidentitet, rubrik, orsak och tid. Under **Import, export och återställning** går det att exportera loggen som JSON eller skapa en AdGuard-lista med exakta video-ID:n. Äldre registrerade video-ID:n kan ingå i båda exporterna utan sparad orsak. AdGuard-listan innehåller endast kosmetiska regler för videokort på YouTube och används i AdGuards webbläsartillägg. AdGuard Home på en router kan filtrera DNS-domäner men kan inte tillämpa sådana regler.

Inställningar, räknare, AI-cache, kanalbetyg och manuella faktabedömningar sparas med `chrome.storage.local`. Räknarna undviker dubbletter bland de senaste 2 500 registrerade video-ID:na. JSON-exporten innehåller filterinställningar och kanallistor. API-nyckel, räknare, cache, kanalbetyg och faktabedömningar ingår inte. Återställning återställer filterinställningar och kanallistor. Chrome rensar tilläggets lokala data när du avinstallerar det.

Tillägget körs på `www.youtube.com` och kan hämta kompletterande video- och kanaldata från samma webbplats. Ollama och Googles API kräver separata frivilliga nätverksbehörigheter. Endast när du klickar på Sök skickas texten i det valda påståendet till Google tillsammans med API-nyckeln. Det finns ingen telemetri, reklam eller prenumeration.

## Tester

- `npm test` testar manifest och filreferenser, kanalidentitet, filtrering, legitimt innehåll, faktastatus och båda nätverksmodulerna med testdata.
- `npm install --no-save --package-lock=false playwright`, följt av `npx playwright install chromium` och `npm run test:chrome`, laddar tillägget i ett separat Chromium-testkonto. Testet använder kontrollerade YouTube-kort för att prova bland annat dynamisk laddning, Shorts och manuella faktadomar.
- Valfritt i PowerShell: sätt `$env:YQF_TEST_LIVE='1'` för ett riktigt YouTube-sökresultat. Sätt `$env:YQF_TEST_OLLAMA='qwen2.5:0.5b'` för Ollama-testet med installerad modell och ett tillåtet tilläggsursprung. Eftersom automatiserade headless-tester inte kan bekräfta Chromes behörighetsdialog kan du flytta loopback-URL:en från `optional_host_permissions` till `host_permissions` i ett separat testexemplar av manifestet. Ange det testexemplarets ursprung i Ollama.
