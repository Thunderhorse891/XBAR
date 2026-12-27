import assert from 'node:assert/strict';
import test from 'node:test';
import { extractRegistrationFields } from '../src/lib/registrationExtraction.js';

test('short alphanumeric registrations require a number label and an intact identifier', () => {
  const read = (text: string) => extractRegistrationFields('Horse Name: COPPER CANYON\n' + text);
  assert.equal(read('Registration Number: qa1234').registrationNumber, 'QA1234');
  assert.equal(read('Reg. No. X1234').registrationNumber, 'X1234');
  assert.equal(read('Registration # QA1234\nRegistration Number: QA8888').identityReviewRequired, true);
  for (const text of [
    'Registration Number: 2026',
    'Registration Date: 2026',
    'AQHA #1234',
    'QA1234',
    'Reg No: QA123',
    'Sire: PAINTED SKY\nReg No: QA1234',
  ]) {
    assert.equal(read(text).registrationNumber, undefined, text);
  }
});

test('unlabeled pedigree identities cannot supply a subject registration, sex or color', () => {
  const chart =
    'THE FAMILY MARE\nBuckskin\nAQHA #1234567 1962 Quarter Horse\nOTHER ANCESTOR\nBay AQHA #7654321 1954 Quarter Horse';
  for (const text of [chart, chart.replace(/\n/g, ' '), chart.toLowerCase()]) {
    const fields = extractRegistrationFields(text);
    assert.equal(fields.identityReviewRequired, true);
    assert.equal(fields.registrationNumber, undefined);
    assert.equal(fields.sex, undefined);
    assert.equal(fields.color, undefined);
  }
  assert.equal(extractRegistrationFields('AQHA #1234567 Year Foaled: 2019').registrationNumber, '1234567');
});

test('a parent color cannot supply the subject color', () => {
  assert.equal(extractRegistrationFields('Horse Name: SPIRIT\nDam: PRETTY HORSE\nColor: Bay').color, undefined);
  assert.equal(
    extractRegistrationFields('Horse Name: SPIRIT\nColor: Sorrel\nDam: PRETTY HORSE\nColor: Bay').color,
    'Sorrel',
  );
});

test('a parent name or parent sex cannot supply the subject sex', () => {
  for (const parent of ['Dam: PRETTY MARE', 'Sire: GOLDEN STUD', 'Dam: PRETTY HORSE\nSex: Mare']) {
    const fields = extractRegistrationFields(`Registered Name: BLUE MOON\nRegistration Number: 1234567\n${parent}`);
    assert.equal(fields.sex, undefined, parent);
  }
  assert.equal(extractRegistrationFields('Registered Name: BLUE MOON\nSex: Gelding\nDam: PRETTY MARE').sex, 'Gelding');
  assert.equal(
    extractRegistrationFields('This bay mare is offered for sale. Registration Number: 9990001\nSire: GOLDEN STUD').sex,
    'Mare',
  );
});

test('birth dates require labeled evidence and a real, unambiguous calendar day', () => {
  const read = (text: string) => extractRegistrationFields(`Name: SPIRIT\n${text}`).foaledOn;
  assert.equal(read('Certificate issued: 2026-10-01'), undefined);
  assert.equal(read('Foaled: 2024-02-31'), undefined);
  assert.equal(read('Foaled: 02/29/2023'), undefined);
  assert.equal(read('Foaled: 02/29/2024'), '2024-02-29');
  assert.equal(read('Date Foaled: 15 March 2019'), '2019-03-15');
  assert.equal(read('Foaled: 2019-03-15\nBirth Date: 2020-03-15'), undefined);
  assert.equal(read('Foaled: unknown\nIssued: 2026-10-01'), undefined);
  assert.equal(read('Sire: OLDER HORSE\nFoaled: 2001-01-01'), undefined);
});

test('unqualified registration fields after a parent cannot become that parent registration', () => {
  for (const suffix of ['\nRegistration Number: 7778889', ' Registration Number: 7778889', '\nReg No: 7778889']) {
    const fields = extractRegistrationFields(`Horse Name: SPIRIT\nDam: PRETTY MARE${suffix}`);
    assert.equal(fields.dam, 'PRETTY MARE');
    assert.equal(fields.damRegistration, undefined, suffix);
    assert.equal(fields.registrationNumber, undefined, 'an unscoped number is not reassigned to the subject either');
  }
  const explicit = extractRegistrationFields('Horse Name: SPIRIT\nDam: PRETTY MARE\nDam Registration Number: 4445556');
  assert.equal(explicit.dam, 'PRETTY MARE');
  assert.equal(explicit.damRegistration, '4445556');
  const named = extractRegistrationFields('Horse Name: SPIRIT\nDam: MY REGISTRATION NOBLE 4445556');
  assert.equal(named.dam, 'MY REGISTRATION NOBLE');
  assert.equal(named.damRegistration, '4445556', 'a field-like word inside a name is not a label');
});

// OCR flattens a certificate into one noisy line; these fixtures mirror that.

test('extracts every field from a flattened AQHA certificate', () => {
  const text =
    'AMERICAN QUARTER HORSE ASSOCIATION CERTIFICATE OF REGISTRATION ' +
    'Registered Name: SMART LITTLE PEPTO Registration Number: 5551234 ' +
    'Foaled: 03/15/2019 Sex: Stallion Color: Sorrel ' +
    'Sire: PEPTOBOONSMAL AQHA 3123456 Dam: SMART LITTLE KITTY AQHA 3987654 ' +
    'Breeder: JOHN DOE Owner: JANE SMITH';

  const fields = extractRegistrationFields(text);
  assert.equal(fields.horseName, 'SMART LITTLE PEPTO');
  assert.equal(fields.registrationNumber, '5551234');
  assert.equal(fields.registry, 'AQHA');
  assert.equal(fields.sex, 'Stud');
  assert.equal(fields.color, 'Sorrel');
  assert.equal(fields.foaledOn, '2019-03-15');
  assert.equal(fields.sire, 'PEPTOBOONSMAL');
  assert.equal(fields.sireRegistration, '3123456');
  assert.equal(fields.dam, 'SMART LITTLE KITTY');
  assert.equal(fields.damRegistration, '3987654');
  assert.equal(fields.ownerName, 'JANE SMITH');
});

test('handles lowercase labels, abbreviated reg numbers, and a gelding', () => {
  const text =
    'certificate of registration name of horse: DOCS BLUE VALENTINE ' +
    'reg no. APHA 0456789 sex: gelding color: blue roan foaled 5/2/2020 ' +
    'sire DOC BAR reg no 0011223 dam BLUE VALENTINE reg no 0044556 owner: RED CANYON RANCH';

  const fields = extractRegistrationFields(text);
  assert.equal(fields.horseName, 'DOCS BLUE VALENTINE');
  assert.equal(fields.registrationNumber, '0456789');
  assert.equal(fields.registry, 'APHA');
  assert.equal(fields.sex, 'Gelding');
  assert.equal(fields.color, 'Blue Roan');
  assert.equal(fields.foaledOn, '2020-05-02');
  assert.equal(fields.sire, 'DOC BAR');
  assert.equal(fields.sireRegistration, '0011223');
  assert.equal(fields.dam, 'BLUE VALENTINE');
  assert.equal(fields.damRegistration, '0044556');
});

test('the horse registration number is never confused with a parent reg number', () => {
  const text =
    'Registration Number: 7778889 Name: FANCY FILLY Sex: Filly Color: Palomino ' +
    'Sire: BIG DADDY AQHA 1112223 Dam: PRETTY MARE AQHA 4445556';
  const fields = extractRegistrationFields(text);
  assert.equal(fields.registrationNumber, '7778889');
  assert.equal(fields.sex, 'Filly');
  assert.equal(fields.color, 'Palomino');
  assert.equal(fields.sireRegistration, '1112223');
  assert.equal(fields.damRegistration, '4445556');
  assert.notEqual(fields.registrationNumber, fields.sireRegistration);
  assert.notEqual(fields.registrationNumber, fields.damRegistration);
});

test('returns an empty object when the text carries no registration data', () => {
  assert.deepEqual(extractRegistrationFields('random invoice text with no horse fields'), {});
  assert.deepEqual(extractRegistrationFields(''), {});
});

test('detects sex and color even without explicit labels', () => {
  const text = 'This bay mare is offered for sale. Registration Number: 9990001';
  const fields = extractRegistrationFields(text);
  assert.equal(fields.sex, 'Mare');
  assert.equal(fields.color, 'Bay');
  assert.equal(fields.registrationNumber, '9990001');
});

/*
 * Two ways a paper produced a wrong NAME rather than no name.
 *
 * Both are the "silent success" shape: the extractor returned something
 * plausible where it should have returned nothing or cleaned what it had, and
 * the wrong value went on to label ownership records and sale material.
 */

test('separator junk from a ruled or tabled scan is stripped from the name', () => {
  // Only the trailing end was cleaned, so a table pipe or a ruled line read as
  // underscores stayed welded to the front of the name. These are worse than a
  // missing name: they carry letters, so the number-named-horse repair pass
  // does not flag them and nobody is ever asked about them.
  const cases: [string, string][] = [
    ['Registered Name | BERRY PEACHY CHIC Reg No 539882319930', 'BERRY PEACHY CHIC'],
    ['Registered Name | BERRY PEACHY CHIC | Reg No 539882319930', 'BERRY PEACHY CHIC'],
    ['Registered Name ___ BLUE VALENTINE DOT COM', 'BLUE VALENTINE DOT COM'],
    ['Registered Name .... BONNY LIL MAN ROGERS', 'BONNY LIL MAN ROGERS'],
    ['Registered Name :: SMART LITTLE LENA', 'SMART LITTLE LENA'],
    ['Registered Name === HOLLYWOOD DUN IT', 'HOLLYWOOD DUN IT'],
  ];

  for (const [text, expected] of cases) {
    assert.equal(extractRegistrationFields(text).horseName, expected, text);
  }
});

test('a parent name is cleaned the same way', () => {
  const fields = extractRegistrationFields('Sire | SHINING SPARK 3344556 Dam ___ MISS KITTY 7788990');
  assert.equal(fields.sire, 'SHINING SPARK');
  assert.equal(fields.dam, 'MISS KITTY');
});

test('"Name of Owner" never becomes the horse name', () => {
  /*
   * The old guard tested the value against /^(?:of\s+)?(?:sire|dam|owner)/,
   * which cannot fire here: `owner` is itself a stop label, so the value is
   * truncated to a bare "of" before that word is reached. The paper named the
   * horse "of".
   */
  assert.equal(extractRegistrationFields('Name of Owner ERIN WYRICK Registration Number 5551234').horseName, undefined);
  assert.equal(extractRegistrationFields('Name of Sire SHINING SPARK').horseName, undefined);
  assert.equal(extractRegistrationFields('Name of Dam MISS KITTY').horseName, undefined);
});

test('a real name that merely starts with a filler word survives', () => {
  // Label context selects horse data; words and articles inside it are kept.
  assert.equal(extractRegistrationFields('Registered Name THE ONE').horseName, 'THE ONE');
  assert.equal(extractRegistrationFields('Registered Name A SHINER NAMED SIOUX').horseName, 'A SHINER NAMED SIOUX');
});

test('a labelled name still reads out of flattened OCR text', () => {
  // Checked because the opposite was claimed: flattening a scan onto one line
  // does NOT break label adjacency, and the recovery-from-filename path is a
  // safety net rather than a substitute for this.
  const flattened =
    'AMERICAN QUARTER HORSE ASSOCIATION CERTIFICATE OF REGISTRATION ' +
    'Registered Name BAR B JOSEYWOOD Registration Number 5551234 ' +
    'Foaled April 12 2019 Sex Mare Color Sorrel Sire SHINING SPARK 3344556 Dam MISS KITTY 7788990';
  const fields = extractRegistrationFields(flattened);
  assert.equal(fields.horseName, 'BAR B JOSEYWOOD');
  assert.equal(fields.registrationNumber, '5551234');
  assert.equal(fields.sire, 'SHINING SPARK');
  assert.equal(fields.dam, 'MISS KITTY');
});

test('punctuation belonging to a value survives field separator cleanup', () => {
  const fields = extractRegistrationFields(
    'Registered Name | *RAFFLES Registration Number 1234567 ' +
      'Sire: *BASK 2345678 Dam: "MISS KITTY" 3456789 Owner: *STAR RANCH',
  );
  assert.equal(fields.horseName, '*RAFFLES');
  assert.equal(fields.sire, '*BASK');
  assert.equal(fields.sireRegistration, '2345678');
  assert.equal(fields.dam, '"MISS KITTY"');
  assert.equal(fields.ownerName, '*STAR RANCH');
  assert.equal(extractRegistrationFields('Registered Name -STAR').horseName, '-STAR');
  assert.equal(extractRegistrationFields('Registered Name .STAR').horseName, '.STAR');
});

test('specific horse-name labels accept names without a word blacklist', () => {
  for (const label of ['Registered Name', 'Horse Name', 'Name of Horse']) {
    for (const name of ['THE', 'OF', 'THIS AND THAT', 'OWNER OF THE RANCH']) {
      assert.equal(extractRegistrationFields(`${label}: ${name} Registration Number 1234567`).horseName, name);
    }
  }
});

test('qualified owner and parent labels do not hide a later horse name', () => {
  assert.equal(
    extractRegistrationFields('Name of Owner: ERIN WYRICK Registered Name: THE Registration Number 1234567').horseName,
    'THE',
  );
  assert.equal(extractRegistrationFields('Owner Name: ERIN WYRICK Registration Number 1234567').horseName, undefined);
  assert.equal(
    extractRegistrationFields('Name of Breeder: ERIN WYRICK Registration Number 1234567').horseName,
    undefined,
  );
  assert.equal(extractRegistrationFields('Name: THE Registration Number 1234567').horseName, 'THE');
});

test('parent-only fragments never supply the horse registration number', () => {
  for (const text of [
    'Sire: SHINING SPARK Reg No 3344556 Dam: MISS KITTY Reg No 7788990',
    'Dam: MISS KITTY Reg No 7788990',
    "Sire's Name: SHINING SPARK Reg No 3344556",
    'Name of Sire: SHINING SPARK Reg No 3344556',
    'Sire: SHINING SPARK Registered Name: SHINING SPARK Registration Number 3344556',
  ]) {
    const fields = extractRegistrationFields(text);
    assert.equal(fields.registrationNumber, undefined, text);
    assert.equal(fields.horseName, undefined, text);
    assert.ok(fields.sireRegistration || fields.damRegistration, text);
  }
});

test('all supported owner-label qualifiers remain owner data', () => {
  for (const label of ['Current Owner', 'Recorded Owner', 'Owner of Record']) {
    const fields = extractRegistrationFields(`Name of ${label}: ERIN WYRICK Registration Number 5551234`);
    assert.equal(fields.horseName, undefined, label);
    assert.equal(fields.ownerName, 'ERIN WYRICK', label);
    const withHorse = extractRegistrationFields(
      `Registered Name: THE ${label}: ERIN WYRICK Registration Number 5551234`,
    );
    assert.equal(withHorse.horseName, 'THE', label);
    assert.equal(withHorse.ownerName, 'ERIN WYRICK', label);
  }
});

test('plain and possessive parent-name labels do not become part of a name', () => {
  for (const [sireLabel, damLabel] of [
    ['Sire Name', 'Dam Name'],
    ["Sire's Name", "Dam's Name"],
    ['Sire’s Name', 'Dam’s Name'],
    ['Name of Sire', 'Name of Dam'],
  ]) {
    for (const withNumbers of [false, true]) {
      const fields = extractRegistrationFields(
        `Registered Name: THE Registration Number 1234567 ` +
          `${sireLabel}: *SHINING SPARK${withNumbers ? ' 3344556' : ''} ` +
          `${damLabel}: MISS KITTY${withNumbers ? ' 7788990' : ''}`,
      );
      assert.equal(fields.horseName, 'THE', sireLabel);
      assert.equal(fields.registrationNumber, '1234567', sireLabel);
      assert.equal(fields.sire, '*SHINING SPARK', sireLabel);
      assert.equal(fields.dam, 'MISS KITTY', damLabel);
      assert.equal(fields.sireRegistration, withNumbers ? '3344556' : undefined, sireLabel);
      assert.equal(fields.damRegistration, withNumbers ? '7788990' : undefined, damLabel);
    }
  }
});

test('an empty field cannot consume the next labeled field', () => {
  for (const divider of ['', '|', '___', '....']) {
    const fields = extractRegistrationFields(`Registered Name: ${divider} Registration Number 1234567`);
    assert.equal(fields.horseName, undefined, divider);
    assert.equal(fields.registrationNumber, '1234567', divider);
    const parents = extractRegistrationFields(`Sire: ${divider} Dam: MISS KITTY 2222222`);
    assert.equal(parents.sire, undefined, divider);
    assert.equal(parents.sireRegistration, undefined, divider);
    assert.equal(parents.dam, 'MISS KITTY', divider);
    assert.equal(parents.damRegistration, '2222222', divider);
  }
});

test('field dividers preserve names beginning with a field-label word', () => {
  for (const divider of [':', '-', '.', '|', '___', '....']) {
    const fields = extractRegistrationFields(
      `Registered Name ${divider} COLOR ME BLUE Registration Number 1234567 ` +
        `Sire ${divider} OWNER OF THE RANCH 3344556 Dam: MISS KITTY 7788990`,
    );
    assert.equal(fields.horseName, 'COLOR ME BLUE', divider);
    assert.equal(fields.sire, 'OWNER OF THE RANCH', divider);
    assert.equal(fields.sireRegistration, '3344556', divider);
  }
});

test('parent words inside the labeled horse name do not start a parent section', () => {
  for (const name of ['DAM GOOD', 'SIRE OF THE WIND']) {
    const fields = extractRegistrationFields(
      `Registered Name: ${name} Registration Number 1234567 Sire: SHINING SPARK 3344556 Dam: MISS KITTY 7788990`,
    );
    assert.equal(fields.horseName, name);
    assert.equal(fields.registrationNumber, '1234567');
  }
});

test('a generic Name must be an unqualified field', () => {
  for (const label of ['Association Name', 'Farm Name', 'Name of Association', 'Name of Farm']) {
    const text = `Name of Owner: ERIN WYRICK ${label}: AQHA Registration Number 5551234`;
    assert.equal(extractRegistrationFields(text).horseName, undefined, label);
    assert.equal(extractRegistrationFields(`${text} Registered Name: THE`).horseName, 'THE', label);
  }
});

test('a standalone Name field retains its line boundary after a certificate heading', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const text = ['AQHA', 'CERTIFICATE OF REGISTRATION', 'Name: BLUE MOON', 'Registration Number: 1234567'].join(
      newline,
    );
    assert.equal(extractRegistrationFields(text).horseName, 'BLUE MOON');
  }
});

test('a parent explicit name cannot displace an earlier horse Name field', () => {
  for (const name of ['BLUE MOON', 'DAM GOOD', 'SIRE OF THE WIND']) {
    const fields = extractRegistrationFields(
      `Name: ${name} Registration Number 1234567 Sire: SHINING SPARK Registered Name: SHINING SPARK Registration Number 3344556`,
    );
    assert.equal(fields.horseName, name);
    assert.equal(fields.registrationNumber, '1234567');
  }
});

test('bare Name remains eligible after recognized headings and complete fields', () => {
  for (const prefix of ['CERTIFICATE OF REGISTRATION', 'AQHA', 'Sex Mare', 'Color Bay']) {
    const fields = extractRegistrationFields(`${prefix} Name: FANCY FILLY Registration Number: 1234567`);
    assert.equal(fields.horseName, 'FANCY FILLY', prefix);
  }
});

test('empty ruled fields cannot consume a bare next label', () => {
  assert.equal(
    extractRegistrationFields('Registered Name: | Sex Mare Registration Number 1234567').horseName,
    undefined,
  );
  const fields = extractRegistrationFields('Sire: | Dam MISS KITTY 2222222');
  assert.equal(fields.sire, undefined);
  assert.equal(fields.sireRegistration, undefined);
  assert.equal(fields.dam, 'MISS KITTY');
  assert.equal(fields.damRegistration, '2222222');
});
