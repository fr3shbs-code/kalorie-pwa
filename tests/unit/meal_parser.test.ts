import { describe, expect, it } from 'vitest';
import {
  isMultiIngredientDescription,
  parsePolishMealDescription,
} from '../../src/engines/nlp/mealParser';

describe('Polish Multi-Ingredient Meal Description Parser', () => {
  it('parses the user sandwich prompt even without commas', () => {
    const text = 'Kanapka z 2 plastrami szynki sopockiej kawałkiem masła i bułka poznańska';
    expect(isMultiIngredientDescription(text)).toBe(true);

    const parsed = parsePolishMealDescription(text);
    expect(parsed.mealName).toBe('Kanapka');
    expect(parsed.ingredients.length).toBe(3);

    expect(parsed.ingredients[0].searchQuery).toBe('szynka sopocka');
    expect(parsed.ingredients[0].inferredGrams).toBe(40); // 2 × 20g

    expect(parsed.ingredients[1].searchQuery).toBe('masło');
    expect(parsed.ingredients[1].inferredGrams).toBe(10); // kawałek masła

    expect(parsed.ingredients[2].searchQuery).toBe('bułka poznańska');
    expect(parsed.ingredients[2].inferredGrams).toBe(75); // 1 bułka poznańska
  });

  it('auto-adds bread when user describes "kanapka z..." without specifying bread', () => {
    const parsed = parsePolishMealDescription('2 kanapki z szynką drobiową, serem żółtym i pomidorem');
    expect(parsed.mealName).toBe('2 kanapki');
    expect(parsed.ingredients[0].searchQuery).toBe('chleb żytni');
    expect(parsed.ingredients[0].inferredGrams).toBe(70); // 2 × 35g
    expect(parsed.ingredients[0].autoAddedNote).toBeTruthy();
    expect(parsed.ingredients.map((i) => i.searchQuery)).toEqual([
      'chleb żytni',
      'szynka drobiowa',
      'ser żółty',
      'pomidor',
    ]);
  });

  it('parses eggs on butter with bread and oatmeal with milk & banana', () => {
    const eggs = parsePolishMealDescription('Jajecznica z 3 jajek na łyżeczce masła i 2 kromki chleba');
    expect(eggs.mealName).toBe('Jajecznica');
    expect(eggs.ingredients.map((i) => [i.searchQuery, i.inferredGrams])).toEqual([
      ['jajko', 168],
      ['masło', 5],
      ['chleb żytni', 70],
    ]);

    const oats = parsePolishMealDescription('Owsianka z 60g płatków owsianych, 200ml mleka i bananem');
    expect(oats.mealName).toBe('Owsianka');
    expect(oats.ingredients.map((i) => [i.searchQuery, i.inferredGrams])).toEqual([
      ['płatki owsiane', 60],
      ['mleko', 200],
      ['banan', 120],
    ]);
  });

  it('keeps food head when the description starts with a concrete product rather than a wrapper', () => {
    const parsed = parsePolishMealDescription('Bułka poznańska z masłem i 2 plastrami sera');
    expect(parsed.mealName).toBe('Bułka poznańska');
    expect(parsed.ingredients.map((i) => i.searchQuery)).toEqual([
      'bułka poznańska',
      'masło',
      'ser żółty',
    ]);
    expect(parsed.ingredients[2].inferredGrams).toBe(44); // 2 × 22g
  });

  it('parses "Bułka wieloziarnista z plastrem szynki dużym" with size multiplier', () => {
    const parsed = parsePolishMealDescription('Bułka wieloziarnista z plastrem szynki dużym');
    expect(parsed.mealName).toBe('Bułka wieloziarnista z plastrem szynki dużym');
    expect(parsed.ingredients.map((i) => i.searchQuery)).toEqual([
      'bułka wieloziarnista',
      'szynka',
    ]);
    expect(parsed.ingredients[0].inferredGrams).toBe(70);
    expect(parsed.ingredients[1].inferredGrams).toBe(28); // 20g × 1.4 (duży)
    expect(parsed.ingredients[1].portionLabel).toContain('duży');
  });
});
