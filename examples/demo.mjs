import { Flux } from "flux-ts";

const flux = new Flux(); // reads BFL_API_KEY

console.log("Generating...");

const image = await flux.generate({
    prompt: "Retro football match poster, blue and white team, Sunday 17:00",
    width: 1024,
    height: 1024,
});

console.log("Image:", image.sample);
console.log("Cost: ", image.cost, "credits");
