---

title: Games that use Maywind
description: Four games that send their statistics to Maywind, what each one is about, and what it measures. You can add yours.
section: Showcase
---

These games use Maywind. The first four are mine ({{fact:maintainer}}, I also make Maywind). If you use it in your game,
[send it to me](#submit-your-game) and I'll add it.

All four use the [TypeScript SDK](/docs/sdks/ts/). Unique events are the different things a game can
report, so winning mission 1 and winning mission 2 count as two. Maywind adds sessions, errors and loading times by itself,
and those aren't counted.

## The Lava Ladle

![A tavern kitchen with a bubbling cauldron over a fire, helpers for hire, and a salamander chef giving a tip.](/games/lava-ladle.webp)

| Made with                 | Plays on              | Unique events            |
| ------------------------- | --------------------- | ------------------------ |
| TypeScript, React, PixiJS | Web browsers, itch.io | 34, such as `helper:buy` |

An idle game about a tavern at the top of a dungeon. You stir a cauldron, hire a newt to stir it for you, and cook
whatever the regulars drag up from below. There are 54 dishes to discover by putting two ingredients in a skillet. You can
also take a lantern and go down to catch the ingredients yourself.

I track five early steps: first helper, first recipe, five recipes, first trip down, and first time moving the inn and
starting over. I also count how often a guess in the skillet works, and how many trips into the dungeon end badly.

[Play in your browser](https://lavaladle.radomski.dev "button") [On itch.io](https://radomskidev.itch.io/lava-ladle "button")

## The Last Greenhouse

![A small glass greenhouse seen from above, with potted flowers, a brass robot holding a watering can, a boiler and a lantern.](/games/the-last-greenhouse.webp)

| Made with                       | Plays on                   | Unique events            |
| ------------------------------- | -------------------------- | ------------------------ |
| JavaScript, three.js, Capacitor | iPhone, iPad, web browsers | 50, such as `place:rose` |

You repair an old greenhouse. You light the boiler, water forgotten seeds, put down benches and pots, and animals move in
if they like the place. A brass robot called Pip helps with the watering. Plants don't die, and there are no ads or
purchases.

The game has chapters, so I track which ones people start and which ones they finish. I also track what they plant and
build, and whether they pick the story or the free garden.

[Try it in your browser](https://thelastgreenhouse.radomski.dev "button") [On the App Store](https://apps.apple.com/app/id6815794503 "button")

## Starfighters of Leuchars

![A cel-shaded starfighter with glowing green engines flying through an asteroid field.](/games/starfighters-of-leuchars.webp)

| Made with            | Plays on                                       | Unique events                    |
| -------------------- | ---------------------------------------------- | -------------------------------- |
| TypeScript, three.js | Web browsers, on computers, phones and tablets | 42, such as `warhost-1 complete` |

A cel-shaded space shooter based on Gloryhammer's album _Space 1993: Wrath of Kor-Virliath_. Its thirteen missions follow the
album's tracks. Most are dogfights and escorts, there is a trench run, and in some you leave the ship and fight on foot. You
can play it on a phone.

For each mission I see how many people start it, win it or lose it, and what killed them. I also see who plays with aim
assist on. That is how I'll find the missions that are too hard.

[Play in your browser](https://starfighters.radomski.dev "button")

This is an unofficial fan game. It is not affiliated with or endorsed by Gloryhammer or Napalm Records.

## Outpost Luna

![A small Moon base at night, with lit habitats, a rover, solar panels and a tall dish antenna under the stars.](/games/outpost-luna.webp)

| Made with                   | Plays on     | Unique events                            |
| --------------------------- | ------------ | ---------------------------------------- |
| TypeScript, React, three.js | Web browsers | 16, such as `mission-2-solar-storm fail` |

A Moon base simulator for children aged 8 to 13, made for the NASA Space Apps Challenge 2026. You have to keep four
astronauts alive through a lunar night. Power, air and space are all limited: turn down the air cleaner to save the battery
and carbon dioxide goes up. The numbers are simplified from NASA's published data. There is a page for teachers.

It sends very little, because children play it: when a mission starts, what day it reached, and why it failed if it did.
You can turn that off in Settings.

[Play in your browser](https://luna.paperplane.builders "button") [For teachers](https://luna.paperplane.builders/teacher.html "button")

> ## Submit your game
>
> If your game uses Maywind and people can play it now, send me its name, a link, a picture and a few sentences about it. If
> the statistics taught you something, add that too. It's free, and I'll show you the text before I publish it.
>
> [Submit your game](mailto:{{fact:contact_general}}?subject=Showcase%3A%20my%20game&body=The%20game%3A%0AWhere%20to%20play%20it%3A%0AWhat%20it%20is%2C%20in%20a%20few%20lines%3A%0AOne%20thing%20the%20numbers%20told%20me%3A%0A%0APlease%20attach%20one%20picture%20you%20have%20the%20rights%20to. "button primary") [Add Maywind first](/docs/quickstart/ "button")

[How Maywind started](/story/)
