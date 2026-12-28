# The Patient Piano

A piano teacher for children on iPhone, iPad or Android: it shows which keys come next, listens to the piano through the microphone and moves on only when it hears the right notes. Sound is analysed on the device and never sent anywhere.

Open: https://vitalicmalachi-ops.github.io/meteo-santier/pian/

- `limbi.js`: interface languages (English, Romanian, Russian)
- `melodii.js`: the first songs, written by hand (all in the public domain)
- `piese/`: the library, from [Mutopia Project](https://www.mutopiaproject.org/) and [OpenScore Lieder Corpus](https://github.com/OpenScore/Lieder) (CC0, pieces whose id starts with `L`) scores, split between the hands. Each piece keeps its own licence (CC0, CC BY or CC BY-SA, field `l`) and the typesetter of the score (field `y`)
- `piesa.js`: turns a MIDI file into a piece
- `ureche.js`: recognises notes and chords
- `sunet/`: Salamander Grand Piano, Alexander Holm, CC BY 3.0
- `font/`: Nunito, SIL Open Font License 1.1
