import { describe, expect, it } from "vitest";

import { keyUnder } from "./keyRules.js";

import type { PyKeyRule } from "./pack.js";

/**
 * Each name with the key its library gives it, as the library documents it:
 * pydantic's configuration page and the cases it tests its generators
 * with, and pyhumps's documentation and the cases it tests.
 */
const KEYS: Record<PyKeyRule, readonly (readonly [string, string])[]> = {
  camelFromWords: [
    ["first_name", "firstName"],
    ["sport", "sport"],
    ["snake_to_camel", "snakeToCamel"],
    ["snake_2_camel", "snake2Camel"],
    ["snake2camel", "snake2Camel"],
    ["_snake_to_camel", "_snakeToCamel"],
    ["snake_to_camel_", "snakeToCamel_"],
    ["__snake_to_camel__", "__snakeToCamel__"],
    ["_snake_2", "_snake2"],
  ],
  pascalFromWords: [
    ["name", "Name"],
    ["language_code", "LanguageCode"],
    ["snake_2_camel", "Snake2Camel"],
    ["snake2camel", "Snake2Camel"],
    ["_snake_to_camel", "_SnakeToCamel"],
    ["snake_2_", "Snake2_"],
  ],
  snakeFromWords: [
    ["camelToSnake", "camel_to_snake"],
    ["camel2Snake", "camel_2_snake"],
    ["CAMELToSnake", "camel_to_snake"],
    ["_CamelToSnake", "_camel_to_snake"],
    ["kebab-Snake", "kebab_snake"],
    ["snakeV2", "snake_v2"],
    ["snake_to_snake", "snake_to_snake"],
  ],
  camelAtSeparators: [
    ["i_look_incredible", "iLookIncredible"],
    ["jack_in_the_box", "jackInTheBox"],
    ["_fallback_url", "_fallbackUrl"],
    ["__scrubber_media___url_", "__scrubberMediaUrl_"],
    ["API", "API"],
    ["APIResponse", "APIResponse"],
    ["whatever_10", "whatever10"],
    ["test-1-2-3-4-5-6", "test123456"],
    ["field_value_2_type", "fieldValue2Type"],
    ["", ""],
  ],
  pascalAtSeparators: [
    ["im_in_this_big_ass_coat", "ImInThisBigAssCoat"],
    ["red_robin", "RedRobin"],
    ["_fallback_url", "_FallbackUrl"],
    ["_url__", "_Url__"],
    ["API", "API"],
    ["APIResponse", "APIResponse"],
    ["", ""],
  ],
  snakeAtCapitals: [
    ["illWearYourGranddadsClothes", "ill_wear_your_granddads_clothes"],
    ["FROMThatThriftShop", "from_that_thrift_shop"],
    ["changePct_", "change_pct_"],
    ["_APIResponse_", "_api_response_"],
    ["memMB", "mem_mb"],
    ["_itemID", "_item_id"],
    ["API", "API"],
  ],
  kebabAtCapitals: [
    ["i_look_incredible", "i-look-incredible"],
    ["white_castle", "white-castle"],
    ["_fallback_url", "_fallback-url"],
    ["__scrubber_media___url_", "__scrubber-media-url_"],
    ["API", "API"],
    ["API_Response", "API-Response"],
  ],
  underscoresForHyphens: [["FROM-That-Thrift-Shop", "FROM_That_Thrift_Shop"]],
};

describe("each alias generator's rule", () => {
  for (const [rule, keys] of Object.entries(KEYS)) {
    it(`gives the keys its library does under ${rule}`, () => {
      expect(
        keys.map(([name]) => [name, keyUnder(rule as PyKeyRule, name)]),
      ).toEqual(keys.map(([name, key]) => [name, key]));
    });
  }
});
