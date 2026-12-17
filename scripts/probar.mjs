// scripts/probar.mjs
import { Flux } from "../dist/index.js";

const flux = new Flux();

console.time("generación");
const imagen = await flux.generate({
    prompt: "retro football match poster, blue and white team, sunday 17:00",
    width: 1024,
    height: 1024,
});
console.timeEnd("generación");

console.log("URL:", imagen.sample);
console.log("Seed:", imagen.seed);