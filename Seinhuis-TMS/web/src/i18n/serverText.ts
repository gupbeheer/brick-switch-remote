// The server sends its errors and waiting texts in English, as it does not know the language of
// each browser. This turns them into the language of the page. A new text on the server needs a
// line here; `serverText.test.ts` finds the ones that are missing.
import { language } from './i18n.ts';

/**
 * English and Dutch. `{name}` stands for what the server filled in and stays as it is;
 * `{name*}` holds a text that is translated too, `{name&}` names joined with "and",
 * `{name,}` translated texts with commas between them.
 */
const DUTCH: ReadonlyArray<readonly [string, string]> = [
  // Waiting
  ['waiting for the position of {item*}', 'wacht tot je de stand van {item} aangeeft'],
  ['waiting for {item*} ({train})', 'wacht op {item} ({train})'],
  ['{trains&} are waiting for each other', '{trains} wachten op elkaar'],
  ['switch at {square}', 'wissel op {square}'],

  // Trains and plans
  ['{train} is not ready', '{train} is niet gereed'],
  ['{train} runs a plan', '{train} voert een plan uit'],
  ['{train} runs no plan', '{train} voert geen plan uit'],
  ['{train} is running', '{train} is bezig'],
  ['{train} is driving', '{train} rijdt'],
  ['{train} is not placed', '{train} staat niet op de baan'],
  ['{train} has no plan', '{train} heeft geen plan'],
  ['{train} is calibrating', '{train} wordt gekalibreerd'],
  ['{train} is not calibrating', '{train} wordt niet gekalibreerd'],
  ['{train} has not left its starting block', '{train} is nog niet uit zijn beginblok'],
  ['{train} is paused', '{train} is gepauzeerd'],
  ['{train} is not paused', '{train} is niet gepauzeerd'],
  ['{train} waits for no switch', '{train} wacht niet op een wissel'],
  ['{train} has no suggestion', '{train} heeft geen voorstel'],
  ['{train} did not pass sensor {sensor}', '{train} is sensor {sensor} niet gepasseerd'],
  ['{block} is not held by {train}', '{block} is niet gereserveerd door {train}'],
  ['{block} is reserved by {train}', '{block} is gereserveerd door {train}'],
  ['{place} is under {train}', '{train} staat op {place}'],
  ['{place} is on the route of {train}', '{place} ligt op de route van {train}'],
  ['plan is empty', 'het plan is leeg'],
  ['plan needs a drive or wait step', 'het plan heeft een rij- of wachtstap nodig'],
  ['stop the plan first', 'stop eerst het plan'],
  ['removed from the drawing by a layout change', 'van de tekening gehaald doordat de baan is gewijzigd'],
  ['plan stopped by a layout change', 'plan gestopt doordat de baan is gewijzigd'],
  ['calibrate {block}', 'kalibreer {block}'],
  ['only in test mode', 'kan alleen in de testmodus'],

  // Routes
  ['{square} is no stop point of {block} in that direction', '{square} is geen stoppunt van {block} in die richting'],
  ['switch at {square} has no motor linked', 'aan de wissel op {square} is geen motor toegewezen'],
  ['switch at {square} has no known position', 'de stand van de wissel op {square} is onbekend'],
  ['route needs switch at {square} both ways', 'de route heeft de wissel op {square} in beide standen nodig'],
  ['track at {square} is in no block', 'het spoor op {square} hoort bij geen blok'],
  ['track ends at {square}', 'het spoor eindigt op {square}'],
  ['cannot turn round at {square}', 'omkeren kan niet op {square}'],
  ['{block} has no stop point in this direction', '{block} heeft geen stoppunt in deze richting'],
  ['no route to {block}', 'geen route naar {block}'],
  ['no next block', 'geen volgend blok'],

  // Sensors
  ['Sensor {sensor} is not on the track drawing', 'Sensor {sensor} staat niet in de baantekening'],
  ['Sensor {sensor} saw a train no plan expects. Every train is stopped.',
    'Sensor {sensor} zag een trein die geen enkel plan verwacht. Alle treinen zijn gestopt.'],

  // Lights and signals
  ['this light belongs to {signal}', 'deze lamp hoort bij {signal}'],
  ['this light follows {name}', 'deze lamp volgt {name}'],
  ['light {light} follows this', 'lamp {light} volgt dit'],
  ['signal {signal} uses this', 'sein {signal} gebruikt dit'],
  ['signal is automatic', 'het sein is automatisch'],
  ['signal has no caution light', 'het sein heeft geen lamp voor voorzichtig'],

  // Hubs, boxes and boards
  ['hub disconnected: {hub}', 'verbinding met hub verbroken: {hub}'],
  ['could not connect hub {hub}: {reason*}', 'kan hub {hub} niet verbinden: {reason}'],
  ['could not stop hub {hub}: {reason*}', 'kan hub {hub} niet stoppen: {reason}'],
  ['could not update hub {hub}: {reason*}', 'kan hub {hub} niet bijwerken: {reason}'],
  ['could not stop {driver}: {reason*}', 'kan {driver} niet stoppen: {reason}'],
  ['could not update the lights: {reason*}', 'kan de lampen niet bijwerken: {reason}'],
  ['could not connect to the MQTT broker', 'kan niet verbinden met de MQTT-broker'],
  ['connect timed out', 'verbinden duurde te lang'],
  ['hub not connected', 'hub is niet verbonden'],
  ['hub did not answer', 'de hub antwoordde niet'],
  ['no answer from the hub', 'geen antwoord van de hub'],
  ['no answer', 'geen antwoord'],
  ['no motor on port {port}', 'geen motor op poort {port}'],
  ['this hub is not supported', 'deze hub wordt niet ondersteund'],
  ['box not paired', 'de kast is niet gekoppeld'],
  ['stop the {box} trains first', 'stop eerst de treinen van {box}'],
  ['{name} did not answer', '{name} antwoordde niet'],
  ['{name} is offline', '{name} is niet online'],
  ['server stopped', 'de server is gestopt'],
  ['advertise failed', 'Bluetooth-uitzending mislukt'],
  ['no reply from BlueZ', 'geen antwoord van BlueZ'],
  ['unsupported platform', 'dit systeem wordt niet ondersteund'],
  ['Powered Up has no switches', 'Powered Up kan geen wissels aansturen'],
  ['MQTT boards drive no trains', 'MQTT-borden kunnen geen treinen aansturen'],

  // Outputs used twice
  ['this hub is already used by another device', 'deze hub wordt al door een ander apparaat gebruikt'],
  ['this hub has no output {output}', 'deze hub heeft geen uitgang {output}'],
  ['outputs {outputs&} share one speed, so they cannot serve {users*}',
    'uitgangen {outputs} delen één snelheid en kunnen daarom niet {users} aansturen'],
  ['output {output} cannot serve {users*}', 'uitgang {output} kan niet {users} aansturen'],
  ['output {output} is used by {users*}', 'uitgang {output} wordt gebruikt door {users}'],
  ['{box} output {output} is used by {users*}', '{box}: uitgang {output} wordt gebruikt door {users}'],
  ['two trains', 'twee treinen'],
  ['two lights', 'twee lampen'],
  ['a train and a switch', 'een trein en een wissel'],
  ['a train and a light', 'een trein en een lamp'],
  ['a light and a train', 'een lamp en een trein'],
  ['a light and a switch', 'een lamp en een wissel'],
  ['board name {board} is reserved', 'bordnaam {board} is gereserveerd'],
  ['board {board} switch {index} is used twice', 'bord {board}, wissel {index} wordt twee keer gebruikt'],
  ['board {board} light {index} is used twice', 'bord {board}, lamp {index} wordt twee keer gebruikt'],
  ['board {board} sensor {index} is used twice', 'bord {board}, sensor {index} wordt twee keer gebruikt'],
  ['{item*} is used twice', '{item} wordt twee keer gebruikt'],
  ['board {board}', 'bord {board}'],

  // Saving
  ['device still has trains, switches, lights or sensors', 'bij dit apparaat horen nog treinen, wissels, lampen of sensoren'],
  ['block {block} is used by {users,}', 'blok {block} wordt gebruikt door {users}'],
  ['signal {signal}', 'sein {signal}'],
  ['the layout was changed elsewhere', 'de baan is elders gewijzigd'],
  ['switch is used in the track layout', 'deze wissel wordt gebruikt in de baantekening'],
  ['light is used in the track layout', 'deze lamp wordt gebruikt in de baantekening'],
  ['signal is used in the track layout', 'dit sein wordt gebruikt in de baantekening'],
  ['sensor is used in the track layout', 'deze sensor wordt gebruikt in de baantekening'],
  ['sensor {sensor} is not in Settings', 'sensor {sensor} staat niet bij Instellingen'],
  ['sensor {sensor} at {square} is not on plain track in a block',
    'sensor {sensor} op {square} ligt niet op recht of gebogen spoor in een blok'],
  ['sensor {sensor} is drawn twice', 'sensor {sensor} is twee keer getekend'],
  ['{square} has two sensors', '{square} heeft twee sensoren'],
  ['Unusable config, moved to {file} ({reason*})', 'Onbruikbare instellingen, verplaatst naar {file} ({reason})'],
  ['Unusable layout, moved to {file} ({reason*})', 'Onbruikbare baantekening, verplaatst naar {file} ({reason})'],
  ['not valid JSON', 'geen geldige JSON'],
  ['invalid config: {reason*}', 'ongeldige instelling: {reason}'],

  // PIN
  ['wrong PIN', 'verkeerde pincode'],
  ['too many wrong PINs, try again later', 'te vaak een verkeerde pincode, probeer het later opnieuw'],
  ['too many wrong PINs', 'te vaak een verkeerde pincode'],
  ['PIN required', 'pincode nodig'],

  // What is wrong with a value
  ['must be a number', 'moet een getal zijn'],
  ['must be a multiple of {step}', 'moet een veelvoud van {step} zijn'],
  ['must be true or false', 'moet waar of onwaar zijn'],
  ['must be text', 'moet tekst zijn'],
  ['must be a non-empty text', 'mag niet leeg zijn'],
  ['must be chosen', 'moet worden gekozen'],
  ['must be an object', 'moet een object zijn'],
  ['must be a list', 'moet een lijst zijn'],
  ['must be at most {count} characters', 'mag hooguit {count} tekens hebben'],
  ['must be one of {values}', 'moet een van deze zijn: {values}'],
  ['must be {min} to {max} in steps of {step}', 'moet {min} tot {max} zijn, in stappen van {step}'],
  ['must be {min} to {max}', 'moet {min} tot {max} zijn'],
  ['must be {min}..{max}', 'moet {min} tot {max} zijn'],
  ['must be {values}', 'moet {values} zijn'],
  ['must match {pattern}', 'moet voldoen aan {pattern}'],
  ['{field} must be {min} to {max} in steps of {step}', '{field} moet {min} tot {max} zijn, in stappen van {step}'],
  ['{field} must be {min} to {max}', '{field} moet {min} tot {max} zijn'],
  ['at most {count}', 'hooguit {count}'],
  ['at least one light', 'minstens één lamp'],
  ['duplicate position', 'dubbele plaats'],
  ['duplicate', 'dubbel'],
  ['only on a switch', 'kan alleen bij een wissel'],
  ['only on a motorised switch', 'kan alleen bij een wissel met motor'],
  ['only on a manual switch', 'kan alleen bij een handwissel'],
  ['already linked to another cell', 'al aan een ander vak toegewezen'],
  ['already on another lamp', 'al bij een andere lamp geplaatst'],
  ['already on another square', 'al op een ander vak geplaatst'],
  ['already in a block', 'hoort al bij een blok'],
  ['already in signal {signal}', 'zit al in sein {signal}'],
  ['light follows something', 'de lamp volgt al iets'],
  ['no track there', 'daar ligt geen spoor'],
  ['not on a cell of this block', 'ligt niet op een vak van dit blok'],
  ['not a point of its cell', 'is geen uitgang van dit vak'],
  ['driver {driver} has no {items}', 'stuurprogramma {driver} ondersteunt geen {items}'],

  // What does not exist, such as just after someone else deleted it
  ['no such train', 'deze trein bestaat niet'],
  ['no such block', 'dit blok bestaat niet'],
  ['no such device', 'dit apparaat bestaat niet'],
  ['no such switch', 'deze wissel bestaat niet'],
  ['no such light', 'deze lamp bestaat niet'],
  ['no such signal', 'dit sein bestaat niet'],
  ['no such sensor', 'deze sensor bestaat niet'],
  ['no such time', 'deze tijd bestaat niet'],
  ['no such {item}', '{item} bestaat niet'],
  ['no manual switch there', 'daar ligt geen handwissel'],
  ['unknown train', 'onbekende trein'],
  ['unknown switch', 'onbekende wissel'],
  ['unknown light', 'onbekende lamp'],
  ['unknown signal', 'onbekend sein'],
  ['unknown device', 'onbekend apparaat'],
  ['unknown driver', 'onbekend stuurprogramma'],
  ['unknown hub', 'onbekende hub'],
  ['unknown aspect', 'onbekend seinbeeld'],
  ['unknown type', 'onbekend type'],
  ['unknown action', 'onbekende actie'],
  ['unknown action: {action}', 'onbekende actie: {action}'],
  ['unknown action "{action}"', 'onbekende actie "{action}"'],
  ['unknown role: {role}', 'onbekende rol: {role}'],
  ['invalid speed', 'ongeldige snelheid'],
  ['invalid speed-up', 'ongeldige versnelling'],
  ['invalid position', 'ongeldige stand'],
  ['invalid light state', 'ongeldige stand van de lamp'],
  ['invalid aspect', 'ongeldig seinbeeld'],
  ['message too large', 'het bericht is te groot'],
  ['not JSON', 'geen JSON'],
  ['not an object', 'geen object'],
  ['{type}: missing or invalid {field}', '{type}: {field} ontbreekt of is ongeldig'],
];

type Kind = '' | '*' | '&' | ',';
interface Rule {
  pattern: RegExp;
  holes: Array<{ name: string; kind: Kind }>;
  dutch: string;
  /** How much of the English is fixed text. */
  fixed: number;
}

const HOLE = /\{(\w+)([*&,]?)\}/g;

// The rule with the most fixed text fits best, so it goes first.
const RULES: Rule[] = DUTCH.map(([english, dutch]) => {
  const holes = [...english.matchAll(HOLE)].map(([, name, kind]) => ({ name, kind: kind as Kind }));
  const parts = english.split(/\{\w+[*&,]?\}/);
  const pattern = new RegExp(`^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+)')}$`, 's');
  return { pattern, holes, dutch, fixed: parts.join('').length };
}).sort((a, b) => b.fixed - a.fixed);

function fill(kind: Kind, value: string): string {
  if (kind === '*') return toDutch(value);
  if (kind === '&') return value.replace(/ and (?!.* and )/s, ' en ');
  if (kind === ',') return value.split(', ').map(toDutch).join(', ');
  return value;
}

function toDutch(text: string): string {
  for (const { pattern, holes, dutch } of RULES) {
    const match = pattern.exec(text);
    if (!match) continue;
    const values = Object.fromEntries(holes.map(({ name, kind }, index) => [name, fill(kind, match[index + 1])]));
    return dutch.replace(/\{(\w+)\}/g, (_, name: string) => values[name]);
  }
  // Something the text is about goes first, such as the name of a train.
  for (let at = text.indexOf(': '); at !== -1; at = text.indexOf(': ', at + 1)) {
    const rest = text.slice(at + 2);
    const translated = toDutch(rest);
    if (translated !== rest) return text.slice(0, at + 2) + translated;
  }
  return text;
}

/** A text from the server in the language of the page; one that is not known stays as it is. */
export function serverText(text: string): string {
  return language() === 'nl' ? toDutch(text).replaceAll('(unnamed)', '(naamloos)') : text;
}
