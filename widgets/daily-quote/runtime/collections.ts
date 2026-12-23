/**
 * The built-in collections, in English.
 *
 * Quotes are short passages from works whose authors died more than 70 years
 * ago, each with the work it comes from. Do not add one without checking it in that work: most
 * popular quotation lists misattribute. Facts are settled and do not date.
 */
export interface Entry {
  readonly text: string;
  readonly author?: string;
  readonly work?: string;
}

const quote = (text: string, author: string, work: string): Entry => ({
  text,
  author,
  work,
});

export const QUOTES: readonly Entry[] = [
  quote(
    "Well done is better than well said.",
    "Benjamin Franklin",
    "Poor Richard’s Almanack",
  ),
  quote(
    "Hope is the thing with feathers that perches in the soul.",
    "Emily Dickinson",
    "Poems",
  ),
  quote(
    "I’m not afraid of storms, for I’m learning how to sail my ship.",
    "Louisa May Alcott",
    "Little Women",
  ),
  quote(
    "The only way to have a friend is to be one.",
    "Ralph Waldo Emerson",
    "Friendship",
  ),
  quote(
    "If there is no struggle, there is no progress.",
    "Frederick Douglass",
    "West India Emancipation",
  ),
  quote(
    "We know what we are, but know not what we may be.",
    "William Shakespeare",
    "Hamlet",
  ),
  quote(
    "What is now proved was once only imagined.",
    "William Blake",
    "The Marriage of Heaven and Hell",
  ),
  quote(
    "If you have built castles in the air, your work need not be lost; that is where they should be. Now put the foundations under them.",
    "Henry David Thoreau",
    "Walden",
  ),
  quote(
    "Little strokes fell great oaks.",
    "Benjamin Franklin",
    "Poor Richard’s Almanack",
  ),
  quote(
    "What do we live for, if it is not to make life less difficult to each other?",
    "George Eliot",
    "Middlemarch",
  ),
  quote(
    "I would always rather be happy than dignified.",
    "Charlotte Brontë",
    "Jane Eyre",
  ),
  quote(
    "How far that little candle throws his beams! So shines a good deed in a naughty world.",
    "William Shakespeare",
    "The Merchant of Venice",
  ),
  quote(
    "Tomorrow is a new day with no mistakes in it yet.",
    "L. M. Montgomery",
    "Anne of Green Gables",
  ),
  quote(
    "Nothing great was ever achieved without enthusiasm.",
    "Ralph Waldo Emerson",
    "Circles",
  ),
  quote(
    "There is nothing in the world so irresistibly contagious as laughter and good humour.",
    "Charles Dickens",
    "A Christmas Carol",
  ),
  quote(
    "To strive, to seek, to find, and not to yield.",
    "Alfred, Lord Tennyson",
    "Ulysses",
  ),
  quote(
    "Our doubts are traitors, and make us lose the good we oft might win by fearing to attempt.",
    "William Shakespeare",
    "Measure for Measure",
  ),
  quote(
    "Let us, then, be up and doing, with a heart for any fate.",
    "Henry Wadsworth Longfellow",
    "A Psalm of Life",
  ),
  quote(
    "When we try to pick out anything by itself, we find it hitched to everything else in the universe.",
    "John Muir",
    "My First Summer in the Sierra",
  ),
  quote(
    "There is no frigate like a book to take us lands away.",
    "Emily Dickinson",
    "Poems",
  ),
  quote(
    "Lost time is never found again.",
    "Benjamin Franklin",
    "Poor Richard’s Almanack",
  ),
  quote(
    "I’m so glad I live in a world where there are Octobers.",
    "L. M. Montgomery",
    "Anne of Green Gables",
  ),
  quote(
    "A man’s reach should exceed his grasp, or what’s a heaven for?",
    "Robert Browning",
    "Andrea del Sarto",
  ),
  quote(
    "It’s no use going back to yesterday, because I was a different person then.",
    "Lewis Carroll",
    "Alice’s Adventures in Wonderland",
  ),
  quote(
    "With malice toward none, with charity for all.",
    "Abraham Lincoln",
    "Second Inaugural Address",
  ),
  quote("A thing of beauty is a joy for ever.", "John Keats", "Endymion"),
  quote(
    "The world is so full of a number of things, I’m sure we should all be as happy as kings.",
    "Robert Louis Stevenson",
    "A Child’s Garden of Verses",
  ),
  quote(
    "There is nothing like staying at home for real comfort.",
    "Jane Austen",
    "Emma",
  ),
  quote(
    "I am the master of my fate, I am the captain of my soul.",
    "William Ernest Henley",
    "Invictus",
  ),
  quote(
    "To err is human, to forgive, divine.",
    "Alexander Pope",
    "An Essay on Criticism",
  ),
];

export const FACTS: readonly Entry[] = [
  {
    text: "Light from the Sun takes a little over eight minutes to reach Earth.",
  },
  { text: "Octopuses have three hearts and blue blood." },
  { text: "A day on Venus is longer than a year on Venus." },
  {
    text: "The Pacific Ocean covers more area than all the land on Earth combined.",
  },
  { text: "Honey bees have five eyes." },
  { text: "Sound travels about four times faster in water than in air." },
  { text: "In botany, a banana is a berry and a strawberry is not." },
  {
    text: "Jupiter is more massive than all the other planets in the solar system combined.",
  },
  { text: "Sharks lived on Earth before trees did." },
  {
    text: "The Eiffel Tower grows by about 15 centimeters in summer, when heat expands its iron.",
  },
  { text: "A group of flamingos is called a flamboyance." },
  { text: "Antarctica is the largest desert on Earth." },
  { text: "Babies are born with about 300 bones. Adults have 206." },
  {
    text: "Water expands by about nine percent when it freezes, which is why ice floats.",
  },
  { text: "Hummingbirds can fly backward." },
  { text: "A bolt of lightning is hotter than the surface of the Sun." },
  { text: "Teaching at Oxford began before the Aztec Empire was founded." },
  { text: "Saturn is less dense than water." },
  {
    text: "The tallest known living tree is a coast redwood more than 115 meters high.",
  },
  { text: "Diamond and pencil graphite are both made of carbon." },
  {
    text: "The word alphabet comes from alpha and beta, the first two Greek letters.",
  },
  { text: "Russia spans eleven time zones." },
  {
    text: "Voyager 1, launched in 1977, is the most distant human-made object.",
  },
  { text: "Cheetahs cannot roar. They purr." },
  {
    text: "The Statue of Liberty is green because its copper skin has weathered.",
  },
  { text: "Earth has about three trillion trees." },
  {
    text: "A typical fair-weather cloud weighs about as much as a hundred elephants.",
  },
  {
    text: "Some monarch butterflies migrate more than 4,000 kilometers to spend the winter.",
  },
  { text: "About 71 percent of Earth’s surface is covered by water." },
];
