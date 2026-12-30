/**
 * Curated Polish fresh/basic staples (fruits, vegetables, dairy, nuts, legumes, bakery)
 * with verified USDA SR Legacy macro + micronutrient profiles.
 *
 * Bridges the gap where unpackaged fresh retail items (e.g. "Jeżyny świeże",
 * "Maliny świeże", "Awokado", "Pieczarki", "Twaróg półtłusty") lack barcodes in
 * OpenFoodFacts PL while their USDA entries have English titles.
 */
import type { CatalogProduct, CookingCategory, Micronutrients, SearchIndexEntry } from '../contracts/types';
import { foldPolish } from '../engines/search/text';

interface StapleSeed {
  id: string;
  name: string;
  aliases?: string[];
  category: string;
  cooking_category?: CookingCategory;
  kcal: number;
  p: number;
  c: number;
  sug?: number;
  fib?: number;
  f: number;
  sat?: number;
  salt?: number;
  micros: Micronutrients;
  default_unit?: 'g' | 'ml';
  portions: { label: string; grams: number; isDefault?: boolean }[];
}

const SEEDS: StapleSeed[] = [
  // Owoce świeże
  {
    id: 'pl_jezyny', name: 'Jeżyny (świeże)', aliases: ['jeżyna', 'jezyny', 'jeżyny świeże'],
    category: 'fruits', kcal: 43, p: 1.4, c: 9.6, sug: 4.9, fib: 5.3, f: 0.5, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 21, vitamin_k_ug: 19.8, vitamin_e_mg: 1.17, vitamin_a_ug: 11, vitamin_b9_ug: 25, potassium_mg: 162, calcium_mg: 29, magnesium_mg: 20, iron_mg: 0.62, zinc_mg: 0.53, phosphorus_mg: 22, copper_mg: 0.165, sodium_mg: 1, water_g: 88.2 },
    portions: [{ label: '1 opakowanie (125g)', grams: 125, isDefault: true }, { label: '1 garść (60g)', grams: 60 }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_maliny', name: 'Maliny (świeże)', aliases: ['malina', 'maliny świeże'],
    category: 'fruits', kcal: 52, p: 1.2, c: 11.9, sug: 4.4, fib: 6.5, f: 0.7, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 26.2, vitamin_k_ug: 7.8, vitamin_e_mg: 0.87, vitamin_b9_ug: 21, potassium_mg: 151, calcium_mg: 25, magnesium_mg: 22, iron_mg: 0.69, zinc_mg: 0.42, phosphorus_mg: 29, sodium_mg: 1, water_g: 85.8 },
    portions: [{ label: '1 opakowanie (125g)', grams: 125, isDefault: true }, { label: '1 garść (60g)', grams: 60 }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_truskawki', name: 'Truskawki (świeże)', aliases: ['truskawka', 'truskawki świeże'],
    category: 'fruits', kcal: 32, p: 0.7, c: 7.7, sug: 4.9, fib: 2.0, f: 0.3, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 58.8, vitamin_b9_ug: 24, vitamin_k_ug: 2.2, potassium_mg: 153, calcium_mg: 16, magnesium_mg: 13, iron_mg: 0.41, phosphorus_mg: 24, sodium_mg: 1, water_g: 91.0 },
    portions: [{ label: '1 porcja (150g)', grams: 150, isDefault: true }, { label: '1 opakowanie (250g)', grams: 250 }, { label: '1 garść (70g)', grams: 70 }],
  },
  {
    id: 'pl_borowki', name: 'Borówki amerykańskie (świeże)', aliases: ['borówka', 'borowka', 'borowki', 'borówki świeże'],
    category: 'fruits', kcal: 57, p: 0.7, c: 14.5, sug: 10.0, fib: 2.4, f: 0.3, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 9.7, vitamin_k_ug: 19.3, vitamin_e_mg: 0.57, vitamin_a_ug: 3, potassium_mg: 77, calcium_mg: 6, magnesium_mg: 6, iron_mg: 0.28, phosphorus_mg: 12, sodium_mg: 1, water_g: 84.2 },
    portions: [{ label: '1 opakowanie (125g)', grams: 125, isDefault: true }, { label: '1 garść (50g)', grams: 50 }, { label: '1 opakowanie (250g)', grams: 250 }],
  },
  {
    id: 'pl_jagody', name: 'Jagody leśne (czarne, świeże)', aliases: ['jagoda', 'czarne jagody'],
    category: 'fruits', kcal: 45, p: 0.8, c: 12.2, sug: 7.4, fib: 3.2, f: 0.6, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 15, vitamin_k_ug: 18, vitamin_a_ug: 5, potassium_mg: 90, calcium_mg: 15, magnesium_mg: 8, iron_mg: 0.7, sodium_mg: 1, water_g: 85.0 },
    portions: [{ label: '1 garść (60g)', grams: 60, isDefault: true }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_czeresnie', name: 'Czereśnie (świeże)', aliases: ['czereśnia', 'czeresnia', 'czeresnie'],
    category: 'fruits', kcal: 63, p: 1.1, c: 16.0, sug: 12.8, fib: 2.1, f: 0.2, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 7, vitamin_a_ug: 3, vitamin_k_ug: 2.1, potassium_mg: 222, calcium_mg: 13, magnesium_mg: 11, iron_mg: 0.36, phosphorus_mg: 21, sodium_mg: 0, water_g: 82.3 },
    portions: [{ label: '1 porcja (150g)', grams: 150, isDefault: true }, { label: '1 garść (75g)', grams: 75 }],
  },
  {
    id: 'pl_wisnie', name: 'Wiśnie (świeże)', aliases: ['wiśnia', 'wisnia', 'wisnie'],
    category: 'fruits', kcal: 50, p: 1.0, c: 12.2, sug: 8.5, fib: 1.6, f: 0.3, sat: 0.1, salt: 0.0,
    micros: { vitamin_c_mg: 10, vitamin_a_ug: 64, potassium_mg: 173, calcium_mg: 16, magnesium_mg: 9, iron_mg: 0.32, sodium_mg: 3, water_g: 86.1 },
    portions: [{ label: '1 porcja (150g)', grams: 150, isDefault: true }],
  },
  {
    id: 'pl_winogrona', name: 'Winogrona (świeże)', aliases: ['winogrono', 'winogrona jasne', 'winogrona ciemne'],
    category: 'fruits', kcal: 69, p: 0.7, c: 18.1, sug: 15.5, fib: 0.9, f: 0.2, sat: 0.1, salt: 0.0,
    micros: { vitamin_c_mg: 3.2, vitamin_k_ug: 14.6, vitamin_b6_mg: 0.086, potassium_mg: 191, calcium_mg: 10, magnesium_mg: 7, iron_mg: 0.36, phosphorus_mg: 20, sodium_mg: 2, water_g: 80.5 },
    portions: [{ label: '1 garść (70g)', grams: 70, isDefault: true }, { label: '1 kiść (200g)', grams: 200 }],
  },
  {
    id: 'pl_gruszka', name: 'Gruszka (świeża)', aliases: ['gruszki'],
    category: 'fruits', kcal: 57, p: 0.4, c: 15.2, sug: 9.8, fib: 3.1, f: 0.1, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 4.3, vitamin_k_ug: 4.4, potassium_mg: 116, calcium_mg: 9, magnesium_mg: 7, iron_mg: 0.18, phosphorus_mg: 12, sodium_mg: 1, water_g: 84.0 },
    portions: [{ label: '1 średnia sztuka (160g)', grams: 160, isDefault: true }],
  },
  {
    id: 'pl_sliwki', name: 'Śliwki (świeże)', aliases: ['śliwka', 'sliwka', 'sliwki'],
    category: 'fruits', kcal: 46, p: 0.7, c: 11.4, sug: 9.9, fib: 1.4, f: 0.3, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 9.5, vitamin_a_ug: 17, vitamin_k_ug: 6.4, potassium_mg: 157, calcium_mg: 6, magnesium_mg: 7, iron_mg: 0.17, sodium_mg: 0, water_g: 87.2 },
    portions: [{ label: '3 sztuki (150g)', grams: 150, isDefault: true }, { label: '1 sztuka (50g)', grams: 50 }],
  },
  {
    id: 'pl_brzoskwinia', name: 'Brzoskwinia (świeża)', aliases: ['brzoskwinie'],
    category: 'fruits', kcal: 39, p: 0.9, c: 9.5, sug: 8.4, fib: 1.5, f: 0.3, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 6.6, vitamin_a_ug: 16, vitamin_e_mg: 0.73, potassium_mg: 190, calcium_mg: 6, magnesium_mg: 9, iron_mg: 0.25, sodium_mg: 0, water_g: 88.9 },
    portions: [{ label: '1 sztuka (150g)', grams: 150, isDefault: true }],
  },
  {
    id: 'pl_nektarynka', name: 'Nektarynka (świeża)', aliases: ['nektarynki'],
    category: 'fruits', kcal: 44, p: 1.1, c: 10.6, sug: 7.9, fib: 1.7, f: 0.3, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 5.4, vitamin_a_ug: 17, vitamin_b3_mg: 1.12, potassium_mg: 201, calcium_mg: 6, magnesium_mg: 9, iron_mg: 0.28, sodium_mg: 0, water_g: 87.6 },
    portions: [{ label: '1 sztuka (140g)', grams: 140, isDefault: true }],
  },
  {
    id: 'pl_arbuz', name: 'Arbuz (świeży)', aliases: ['arbuzy'],
    category: 'fruits', kcal: 30, p: 0.6, c: 7.6, sug: 6.2, fib: 0.4, f: 0.2, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 8.1, vitamin_a_ug: 28, potassium_mg: 112, calcium_mg: 7, magnesium_mg: 10, iron_mg: 0.24, sodium_mg: 1, water_g: 91.5 },
    portions: [{ label: '1 duży kawałek (250g)', grams: 250, isDefault: true }],
  },
  {
    id: 'pl_kiwi', name: 'Kiwi (świeże)', aliases: ['kiwi zielone'],
    category: 'fruits', kcal: 61, p: 1.1, c: 14.7, sug: 9.0, fib: 3.0, f: 0.5, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 92.7, vitamin_k_ug: 40.3, vitamin_e_mg: 1.46, vitamin_b9_ug: 25, potassium_mg: 312, calcium_mg: 34, magnesium_mg: 17, iron_mg: 0.31, phosphorus_mg: 34, sodium_mg: 3, water_g: 83.1 },
    portions: [{ label: '1 sztuka (75g)', grams: 75, isDefault: true }, { label: '2 sztuki (150g)', grams: 150 }],
  },
  {
    id: 'pl_pomarancza', name: 'Pomarańcza (świeża)', aliases: ['pomarańcze', 'pomarancza', 'pomarancze'],
    category: 'fruits', kcal: 47, p: 0.9, c: 11.8, sug: 9.4, fib: 2.4, f: 0.1, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 53.2, vitamin_b9_ug: 30, vitamin_b1_mg: 0.087, vitamin_a_ug: 11, potassium_mg: 181, calcium_mg: 40, magnesium_mg: 10, iron_mg: 0.1, sodium_mg: 0, water_g: 86.8 },
    portions: [{ label: '1 średnia sztuka (180g)', grams: 180, isDefault: true }],
  },
  {
    id: 'pl_mandarynka', name: 'Mandarynka (świeża)', aliases: ['mandarynki'],
    category: 'fruits', kcal: 53, p: 0.8, c: 13.3, sug: 10.6, fib: 1.8, f: 0.3, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 26.7, vitamin_a_ug: 34, vitamin_b9_ug: 16, potassium_mg: 166, calcium_mg: 37, magnesium_mg: 12, iron_mg: 0.15, sodium_mg: 2, water_g: 85.2 },
    portions: [{ label: '1 sztuka (70g)', grams: 70, isDefault: true }, { label: '2 sztuki (140g)', grams: 140 }],
  },
  {
    id: 'pl_grejpfrut', name: 'Grejpfrut (świeży)', aliases: ['grejpfruty', 'grapefruit'],
    category: 'fruits', kcal: 42, p: 0.8, c: 10.7, sug: 6.9, fib: 1.6, f: 0.1, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 31.2, vitamin_a_ug: 58, potassium_mg: 135, calcium_mg: 22, magnesium_mg: 9, iron_mg: 0.08, sodium_mg: 0, water_g: 88.1 },
    portions: [{ label: '1/2 sztuki (150g)', grams: 150, isDefault: true }, { label: '1 sztuka (300g)', grams: 300 }],
  },
  {
    id: 'pl_cytryna', name: 'Cytryna (świeża)', aliases: ['cytryny', 'sok z cytryny'],
    category: 'fruits', kcal: 29, p: 1.1, c: 9.3, sug: 2.5, fib: 2.8, f: 0.3, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 53, potassium_mg: 138, calcium_mg: 26, magnesium_mg: 8, iron_mg: 0.6, sodium_mg: 2, water_g: 89.0 },
    portions: [{ label: '1 plaster (15g)', grams: 15, isDefault: true }, { label: '1 sztuka (80g)', grams: 80 }],
  },
  {
    id: 'pl_awokado', name: 'Awokado (świeże)', aliases: ['avocado', 'awokado hass'],
    category: 'fruits', kcal: 160, p: 2.0, c: 8.5, sug: 0.7, fib: 6.7, f: 14.7, sat: 2.1, salt: 0.02,
    micros: { vitamin_k_ug: 21, vitamin_b9_ug: 81, vitamin_c_mg: 10, vitamin_e_mg: 2.07, vitamin_b5_mg: 1.39, vitamin_b6_mg: 0.257, potassium_mg: 485, magnesium_mg: 29, calcium_mg: 12, iron_mg: 0.55, zinc_mg: 0.64, phosphorus_mg: 52, sodium_mg: 7, water_g: 73.2 },
    portions: [{ label: '1/2 sztuki (70g)', grams: 70, isDefault: true }, { label: '1 sztuka bez pestki (140g)', grams: 140 }],
  },
  {
    id: 'pl_mango', name: 'Mango (świeże)', aliases: ['mango dojrzałe'],
    category: 'fruits', kcal: 60, p: 0.8, c: 15.0, sug: 13.7, fib: 1.6, f: 0.4, sat: 0.1, salt: 0.0,
    micros: { vitamin_c_mg: 36.4, vitamin_a_ug: 54, vitamin_b9_ug: 43, vitamin_e_mg: 0.9, potassium_mg: 168, calcium_mg: 11, magnesium_mg: 10, iron_mg: 0.16, sodium_mg: 1, water_g: 83.5 },
    portions: [{ label: '1/2 sztuki (150g)', grams: 150, isDefault: true }],
  },
  {
    id: 'pl_ananas', name: 'Ananas (świeży)', aliases: ['ananasy'],
    category: 'fruits', kcal: 50, p: 0.5, c: 13.1, sug: 9.9, fib: 1.4, f: 0.1, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 47.8, vitamin_b6_mg: 0.112, vitamin_b9_ug: 18, potassium_mg: 109, calcium_mg: 13, magnesium_mg: 12, iron_mg: 0.29, sodium_mg: 1, water_g: 86.0 },
    portions: [{ label: '1 plaster (80g)', grams: 80, isDefault: true }, { label: '150g', grams: 150 }],
  },

  // Warzywa świeże (z kategorią obróbki termicznej!)
  {
    id: 'pl_papryka', name: 'Papryka czerwona (surowa)', aliases: ['papryka', 'papryka żółta', 'papryka zielona'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 31, p: 1.0, c: 6.0, sug: 4.2, fib: 2.1, f: 0.3, sat: 0.0, salt: 0.01,
    micros: { vitamin_c_mg: 127.7, vitamin_a_ug: 157, vitamin_b6_mg: 0.291, vitamin_e_mg: 1.58, vitamin_b9_ug: 46, potassium_mg: 211, calcium_mg: 7, magnesium_mg: 12, iron_mg: 0.43, sodium_mg: 4, water_g: 92.2 },
    portions: [{ label: '1 średnia sztuka (150g)', grams: 150, isDefault: true }, { label: '1/2 sztuki (75g)', grams: 75 }],
  },
  {
    id: 'pl_cukinia', name: 'Cukinia (surowa)', aliases: ['cukinie', 'kabaczek'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 17, p: 1.2, c: 3.1, sug: 2.5, fib: 1.0, f: 0.3, sat: 0.1, salt: 0.02,
    micros: { vitamin_c_mg: 17.9, vitamin_b6_mg: 0.163, vitamin_b9_ug: 24, potassium_mg: 261, calcium_mg: 16, magnesium_mg: 18, iron_mg: 0.37, phosphorus_mg: 38, sodium_mg: 8, water_g: 94.8 },
    portions: [{ label: '1/2 sztuki (150g)', grams: 150, isDefault: true }, { label: '1 sztuka (300g)', grams: 300 }],
  },
  {
    id: 'pl_kalafior', name: 'Kalafior (surowy)', aliases: ['kalafiory'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 25, p: 1.9, c: 5.0, sug: 1.9, fib: 2.0, f: 0.3, sat: 0.1, salt: 0.07,
    micros: { vitamin_c_mg: 48.2, vitamin_k_ug: 15.5, vitamin_b9_ug: 57, vitamin_b6_mg: 0.184, potassium_mg: 299, calcium_mg: 22, magnesium_mg: 15, iron_mg: 0.42, phosphorus_mg: 44, sodium_mg: 30, water_g: 92.1 },
    portions: [{ label: '1 porcja (200g)', grams: 200, isDefault: true }],
  },
  {
    id: 'pl_pieczarki', name: 'Pieczarki (surowe)', aliases: ['pieczarka', 'pieczarki białe', 'pieczarki brunatne'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 22, p: 3.1, c: 3.3, sug: 2.0, fib: 1.0, f: 0.3, sat: 0.0, salt: 0.01,
    micros: { vitamin_b2_mg: 0.402, vitamin_b3_mg: 3.61, vitamin_b5_mg: 1.5, vitamin_d_ug: 0.2, selenium_ug: 9.3, copper_mg: 0.318, potassium_mg: 318, phosphorus_mg: 86, magnesium_mg: 9, iron_mg: 0.5, zinc_mg: 0.52, sodium_mg: 5, water_g: 92.5 },
    portions: [{ label: '1 porcja (100g)', grams: 100, isDefault: true }, { label: '1 opakowanie (250g)', grams: 250 }],
  },
  {
    id: 'pl_cebula', name: 'Cebula (surowa)', aliases: ['cebula biała', 'cebula czerwona', 'cebula żółta'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 40, p: 1.1, c: 9.3, sug: 4.2, fib: 1.7, f: 0.1, sat: 0.0, salt: 0.01,
    micros: { vitamin_c_mg: 7.4, vitamin_b6_mg: 0.12, vitamin_b9_ug: 19, potassium_mg: 146, calcium_mg: 23, magnesium_mg: 10, iron_mg: 0.21, phosphorus_mg: 29, sodium_mg: 4, water_g: 89.1 },
    portions: [{ label: '1 średnia sztuka (100g)', grams: 100, isDefault: true }, { label: '1/2 sztuki (50g)', grams: 50 }],
  },
  {
    id: 'pl_czosnek', name: 'Czosnek (świeży)', aliases: ['ząbek czosnku'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 149, p: 6.4, c: 33.1, sug: 1.0, fib: 2.1, f: 0.5, sat: 0.1, salt: 0.04,
    micros: { vitamin_c_mg: 31.2, vitamin_b6_mg: 1.235, calcium_mg: 181, potassium_mg: 401, phosphorus_mg: 153, magnesium_mg: 25, iron_mg: 1.7, zinc_mg: 1.16, selenium_ug: 14.2, sodium_mg: 17, water_g: 58.6 },
    portions: [{ label: '1 ząbek (5g)', grams: 5, isDefault: true }, { label: '2 ząbki (10g)', grams: 10 }],
  },
  {
    id: 'pl_kapusta_kiszona', name: 'Kapusta kiszona', aliases: ['kapusta kwaszona'],
    category: 'vegetables', kcal: 19, p: 0.9, c: 4.3, sug: 1.8, fib: 2.9, f: 0.1, sat: 0.0, salt: 1.65,
    micros: { vitamin_c_mg: 14.7, vitamin_k_ug: 13, vitamin_b6_mg: 0.13, potassium_mg: 170, calcium_mg: 30, magnesium_mg: 13, iron_mg: 1.47, sodium_mg: 661, water_g: 92.5 },
    portions: [{ label: '1 porcja (100g)', grams: 100, isDefault: true }, { label: '150g', grams: 150 }],
  },
  {
    id: 'pl_burak', name: 'Burak czerwony (surowy)', aliases: ['buraki', 'buraczki'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 43, p: 1.6, c: 9.6, sug: 6.8, fib: 2.8, f: 0.2, sat: 0.0, salt: 0.2,
    micros: { vitamin_b9_ug: 109, vitamin_c_mg: 4.9, potassium_mg: 325, magnesium_mg: 23, calcium_mg: 16, iron_mg: 0.8, phosphorus_mg: 40, sodium_mg: 78, water_g: 87.6 },
    portions: [{ label: '1 średni burak (120g)', grams: 120, isDefault: true }],
  },
  {
    id: 'pl_batat', name: 'Batat / słodki ziemniak (surowy)', aliases: ['bataty', 'slodki ziemniak', 'słodkie ziemniaki'],
    category: 'potatoes', cooking_category: 'potato', kcal: 86, p: 1.6, c: 20.1, sug: 4.2, fib: 3.0, f: 0.1, sat: 0.0, salt: 0.14,
    micros: { vitamin_a_ug: 709, vitamin_c_mg: 2.4, vitamin_b6_mg: 0.209, vitamin_b5_mg: 0.8, potassium_mg: 337, calcium_mg: 30, magnesium_mg: 25, iron_mg: 0.61, phosphorus_mg: 47, sodium_mg: 55, water_g: 77.3 },
    portions: [{ label: '1 średni batat (200g)', grams: 200, isDefault: true }, { label: '250g', grams: 250 }],
  },
  {
    id: 'pl_rzodkiewka', name: 'Rzodkiewka (świeża)', aliases: ['rzodkiewki'],
    category: 'vegetables', kcal: 16, p: 0.7, c: 3.4, sug: 1.9, fib: 1.6, f: 0.1, sat: 0.0, salt: 0.1,
    micros: { vitamin_c_mg: 14.8, vitamin_b9_ug: 25, potassium_mg: 233, calcium_mg: 25, magnesium_mg: 10, iron_mg: 0.34, sodium_mg: 39, water_g: 95.3 },
    portions: [{ label: '5 sztuk (75g)', grams: 75, isDefault: true }],
  },
  {
    id: 'pl_salata', name: 'Sałata lodowa / masłowa (świeża)', aliases: ['salata', 'sałata rzymska'],
    category: 'vegetables', cooking_category: 'veg_leafy', kcal: 14, p: 0.9, c: 3.0, sug: 2.0, fib: 1.2, f: 0.1, sat: 0.0, salt: 0.02,
    micros: { vitamin_k_ug: 24.1, vitamin_a_ug: 25, vitamin_b9_ug: 29, vitamin_c_mg: 2.8, potassium_mg: 141, calcium_mg: 18, magnesium_mg: 7, iron_mg: 0.41, sodium_mg: 10, water_g: 95.6 },
    portions: [{ label: '1 porcja (50g)', grams: 50, isDefault: true }],
  },
  {
    id: 'pl_rukola', name: 'Rukola (świeża)', aliases: ['rukola'],
    category: 'vegetables', cooking_category: 'veg_leafy', kcal: 25, p: 2.6, c: 3.7, sug: 2.1, fib: 1.6, f: 0.7, sat: 0.1, salt: 0.07,
    micros: { vitamin_k_ug: 108.6, vitamin_a_ug: 119, vitamin_b9_ug: 97, vitamin_c_mg: 15, calcium_mg: 160, potassium_mg: 369, magnesium_mg: 47, iron_mg: 1.46, sodium_mg: 27, water_g: 91.7 },
    portions: [{ label: '1 garść (25g)', grams: 25, isDefault: true }, { label: '1 opakowanie (100g)', grams: 100 }],
  },
  {
    id: 'pl_fasolka_szparagowa', name: 'Fasolka szparagowa (surowa)', aliases: ['fasolka żółta', 'fasolka zielona'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 31, p: 1.8, c: 7.0, sug: 3.3, fib: 2.7, f: 0.2, sat: 0.0, salt: 0.01,
    micros: { vitamin_c_mg: 12.2, vitamin_k_ug: 43, vitamin_a_ug: 35, vitamin_b9_ug: 33, potassium_mg: 211, calcium_mg: 37, magnesium_mg: 25, iron_mg: 1.03, sodium_mg: 6, water_g: 90.3 },
    portions: [{ label: '1 porcja (150g)', grams: 150, isDefault: true }],
  },

  // Nabiał bazowy
  {
    id: 'pl_twarog_chudy', name: 'Twaróg chudy (ser biały)', aliases: ['twaróg', 'twarog', 'ser biały chudy'],
    category: 'dairy', kcal: 99, p: 19.8, c: 3.5, sug: 3.5, fib: 0, f: 0.5, sat: 0.3, salt: 0.1,
    micros: { calcium_mg: 96, phosphorus_mg: 240, potassium_mg: 119, vitamin_b12_ug: 0.9, vitamin_b2_mg: 0.45, zinc_mg: 0.7, selenium_ug: 14, sodium_mg: 40, water_g: 75.5 },
    portions: [{ label: '1/2 kostki (125g)', grams: 125, isDefault: true }, { label: '1 kostka (250g)', grams: 250 }],
  },
  {
    id: 'pl_twarog_poltlusty', name: 'Twaróg półtłusty (ser biały)', aliases: ['twaróg półtłusty', 'twarog poltlusty', 'ser biały półtłusty'],
    category: 'dairy', kcal: 133, p: 18.7, c: 3.7, sug: 3.7, fib: 0, f: 4.7, sat: 3.0, salt: 0.1,
    micros: { calcium_mg: 94, phosphorus_mg: 225, potassium_mg: 115, vitamin_a_ug: 45, vitamin_b12_ug: 0.9, vitamin_b2_mg: 0.44, zinc_mg: 0.7, sodium_mg: 40, water_g: 72.0 },
    portions: [{ label: '1/2 kostki (125g)', grams: 125, isDefault: true }, { label: '1 kostka (250g)', grams: 250 }],
  },
  {
    id: 'pl_serek_wiejski', name: 'Serek wiejski (klasyczny)', aliases: ['serek wiejski naturalny', 'cottage cheese'],
    category: 'dairy', kcal: 98, p: 11.1, c: 3.4, sug: 2.7, fib: 0, f: 4.3, sat: 1.7, salt: 0.85,
    micros: { calcium_mg: 83, phosphorus_mg: 159, potassium_mg: 104, vitamin_b12_ug: 0.43, vitamin_b2_mg: 0.16, selenium_ug: 9.7, sodium_mg: 340, water_g: 79.8 },
    portions: [{ label: '1 opakowanie (200g)', grams: 200, isDefault: true }, { label: '150g', grams: 150 }],
  },
  {
    id: 'pl_skyr_naturalny', name: 'Skyr naturalny (jogurt islandzki)', aliases: ['skyr'],
    category: 'dairy', kcal: 64, p: 12.0, c: 4.0, sug: 4.0, fib: 0, f: 0.0, sat: 0.0, salt: 0.1,
    micros: { calcium_mg: 150, phosphorus_mg: 165, potassium_mg: 155, vitamin_b12_ug: 0.8, vitamin_b2_mg: 0.22, sodium_mg: 40, water_g: 83.0 },
    portions: [{ label: '1 kubek (150g)', grams: 150, isDefault: true }, { label: '1 duże opakowanie (450g)', grams: 450 }],
  },
  {
    id: 'pl_jogurt_grecki', name: 'Jogurt grecki (naturalny)', aliases: ['jogurt typu greckiego'],
    category: 'dairy', kcal: 115, p: 4.2, c: 4.5, sug: 4.5, fib: 0, f: 9.0, sat: 5.8, salt: 0.12,
    micros: { calcium_mg: 115, phosphorus_mg: 110, potassium_mg: 141, vitamin_b12_ug: 0.5, vitamin_b2_mg: 0.2, vitamin_a_ug: 85, sodium_mg: 48, water_g: 81.0 },
    portions: [{ label: '1 porcja (150g)', grams: 150, isDefault: true }, { label: '1 kubek (400g)', grams: 400 }],
  },
  {
    id: 'pl_kefir', name: 'Kefir naturalny 2%', aliases: ['kefir'],
    category: 'dairy', kcal: 51, p: 3.4, c: 4.7, sug: 4.7, fib: 0, f: 2.0, sat: 1.3, salt: 0.1,
    micros: { calcium_mg: 120, phosphorus_mg: 98, potassium_mg: 150, vitamin_b12_ug: 0.4, vitamin_b2_mg: 0.17, sodium_mg: 42, water_g: 89.0 },
    portions: [{ label: '1 szklanka (250g)', grams: 250, isDefault: true }, { label: '1 kubek (400g)', grams: 400 }],
  },
  {
    id: 'pl_mozzarella', name: 'Ser Mozzarella (kulka)', aliases: ['mozzarella', 'mozzarella light'],
    category: 'dairy', kcal: 280, p: 22.2, c: 2.2, sug: 1.0, fib: 0, f: 20.0, sat: 12.8, salt: 0.65,
    micros: { calcium_mg: 505, phosphorus_mg: 354, vitamin_b12_ug: 2.28, vitamin_a_ug: 179, zinc_mg: 2.92, selenium_ug: 17, sodium_mg: 260, water_g: 54.0 },
    portions: [{ label: '1 kulka (125g)', grams: 125, isDefault: true }, { label: '1/2 kulki (62g)', grams: 62 }],
  },
  {
    id: 'pl_feta', name: 'Ser Feta', aliases: ['feta', 'ser sałatkowy'],
    category: 'dairy', kcal: 264, p: 14.2, c: 4.1, sug: 4.1, fib: 0, f: 21.3, sat: 14.9, salt: 2.29,
    micros: { calcium_mg: 493, phosphorus_mg: 337, vitamin_b12_ug: 1.69, vitamin_b2_mg: 0.844, vitamin_a_ug: 125, zinc_mg: 2.88, sodium_mg: 917, water_g: 55.2 },
    portions: [{ label: '1 porcja (50g)', grams: 50, isDefault: true }],
  },

  // Orzechy, nasiona, strączki, pieczywo
  {
    id: 'pl_orzechy_wloskie', name: 'Orzechy włoskie', aliases: ['orzech włoski', 'orzechy wloskie'],
    category: 'legumes_nuts', kcal: 654, p: 15.2, c: 13.7, sug: 2.6, fib: 6.7, f: 65.2, sat: 6.1, salt: 0.01,
    micros: { magnesium_mg: 158, phosphorus_mg: 346, potassium_mg: 441, calcium_mg: 98, iron_mg: 2.91, zinc_mg: 3.09, copper_mg: 1.59, vitamin_b6_mg: 0.537, vitamin_b9_ug: 98, vitamin_e_mg: 0.7, sodium_mg: 2, water_g: 4.1 },
    portions: [{ label: '1 garść (30g)', grams: 30, isDefault: true }],
  },
  {
    id: 'pl_migdaly', name: 'Migdały (naturalne)', aliases: ['migdal', 'migdaly', 'migdał'],
    category: 'legumes_nuts', kcal: 579, p: 21.2, c: 21.6, sug: 4.4, fib: 12.5, f: 49.9, sat: 3.8, salt: 0.0,
    micros: { vitamin_e_mg: 25.6, vitamin_b2_mg: 1.138, magnesium_mg: 270, calcium_mg: 269, phosphorus_mg: 481, potassium_mg: 733, iron_mg: 3.71, zinc_mg: 3.12, copper_mg: 1.03, sodium_mg: 1, water_g: 4.4 },
    portions: [{ label: '1 garść (30g)', grams: 30, isDefault: true }],
  },
  {
    id: 'pl_nerkowce', name: 'Orzechy nerkowca', aliases: ['nerkowce', 'nerkowiec'],
    category: 'legumes_nuts', kcal: 553, p: 18.2, c: 30.2, sug: 5.9, fib: 3.3, f: 43.9, sat: 7.8, salt: 0.03,
    micros: { magnesium_mg: 292, phosphorus_mg: 593, potassium_mg: 660, iron_mg: 6.68, zinc_mg: 5.78, copper_mg: 2.2, selenium_ug: 19.9, vitamin_k_ug: 34.1, vitamin_b6_mg: 0.417, sodium_mg: 12, water_g: 5.2 },
    portions: [{ label: '1 garść (30g)', grams: 30, isDefault: true }],
  },
  {
    id: 'pl_maslo_orzechowe', name: 'Masło orzechowe 100% (z orzeszków ziemnych)', aliases: ['pasta orzechowa', 'krem orzechowy', 'maslo orzechowe'],
    category: 'legumes_nuts', kcal: 598, p: 25.0, c: 16.0, sug: 4.5, fib: 8.0, f: 50.0, sat: 8.5, salt: 0.02,
    micros: { vitamin_e_mg: 9.0, vitamin_b3_mg: 13.4, vitamin_b6_mg: 0.45, vitamin_b9_ug: 92, magnesium_mg: 168, phosphorus_mg: 358, potassium_mg: 649, zinc_mg: 2.9, iron_mg: 1.9, sodium_mg: 10, water_g: 1.8 },
    portions: [{ label: '1 łyżka (20g)', grams: 20, isDefault: true }, { label: '1 łyżeczka (10g)', grams: 10 }],
  },
  {
    id: 'pl_miod', name: 'Miód pszczeli (naturalny)', aliases: ['miod', 'miód wielokwiatowy', 'miód lipowy'],
    category: 'sweets_snacks', kcal: 304, p: 0.3, c: 82.4, sug: 82.1, fib: 0.2, f: 0.0, sat: 0.0, salt: 0.01,
    micros: { potassium_mg: 52, calcium_mg: 6, iron_mg: 0.42, vitamin_c_mg: 0.5, sodium_mg: 4, water_g: 17.1 },
    portions: [{ label: '1 łyżeczka (12g)', grams: 12, isDefault: true }, { label: '1 łyżka (25g)', grams: 25 }],
  },
  {
    id: 'pl_kajzerka', name: 'Bułka kajzerka (pszenna)', aliases: ['kajzerka', 'bulka kajzerka', 'bułka pszenna'],
    category: 'bakery', kcal: 296, p: 8.5, c: 58.0, sug: 2.5, fib: 2.4, f: 3.2, sat: 0.7, salt: 1.25,
    micros: { iron_mg: 2.1, calcium_mg: 40, magnesium_mg: 24, potassium_mg: 115, vitamin_b1_mg: 0.16, vitamin_b3_mg: 1.8, sodium_mg: 500, water_g: 28.0 },
    portions: [{ label: '1 bułka (55g)', grams: 55, isDefault: true }, { label: '2 bułki (110g)', grams: 110 }],
  },
  {
    id: 'pl_grahamka', name: 'Bułka grahamka', aliases: ['grahamka', 'bulka grahamka'],
    category: 'bakery', kcal: 258, p: 8.9, c: 51.0, sug: 2.1, fib: 6.2, f: 1.9, sat: 0.4, salt: 1.15,
    micros: { magnesium_mg: 55, phosphorus_mg: 165, iron_mg: 2.3, potassium_mg: 210, zinc_mg: 1.4, vitamin_b1_mg: 0.22, sodium_mg: 460, water_g: 33.0 },
    portions: [{ label: '1 bułka (70g)', grams: 70, isDefault: true }],
  },
  {
    id: 'pl_bulka_wieloziarnista', name: 'Bułka wieloziarnista', aliases: ['bułka wieloziarnista', 'bulka wieloziarnista', 'wieloziarnista', 'bułka z ziarnami', 'bulka z ziarnami', 'bułka pełnoziarnista', 'bulka pelnoziarnista'],
    category: 'bakery', kcal: 268, p: 9.5, c: 46.5, sug: 2.3, fib: 5.8, f: 4.8, sat: 0.7, salt: 1.18,
    micros: { magnesium_mg: 62, phosphorus_mg: 175, iron_mg: 2.5, potassium_mg: 225, zinc_mg: 1.5, vitamin_b1_mg: 0.24, sodium_mg: 472, water_g: 31.5 },
    portions: [{ label: '1 bułka (70g)', grams: 70, isDefault: true }, { label: '1/2 bułki (35g)', grams: 35 }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_tofu', name: 'Tofu naturalne', aliases: ['tofu'],
    category: 'legumes_nuts', cooking_category: 'veg_firm', kcal: 144, p: 15.8, c: 2.8, sug: 0.6, fib: 2.3, f: 8.7, sat: 1.3, salt: 0.03,
    micros: { calcium_mg: 350, iron_mg: 2.66, magnesium_mg: 58, phosphorus_mg: 190, potassium_mg: 237, zinc_mg: 1.57, selenium_ug: 17.4, copper_mg: 0.378, sodium_mg: 14, water_g: 70.0 },
    portions: [{ label: '1 kostka (180g)', grams: 180, isDefault: true }, { label: '1/2 kostki (90g)', grams: 90 }],
  },
  {
    id: 'pl_soczewica', name: 'Soczewica czerwona (sucha)', aliases: ['soczewica', 'soczewica zielona'],
    category: 'legumes_nuts', cooking_category: 'groats_buckwheat', kcal: 352, p: 24.6, c: 63.4, sug: 2.0, fib: 10.7, f: 1.1, sat: 0.2, salt: 0.02,
    micros: { vitamin_b9_ug: 479, iron_mg: 6.51, magnesium_mg: 47, phosphorus_mg: 281, potassium_mg: 677, zinc_mg: 3.27, vitamin_b1_mg: 0.873, vitamin_b6_mg: 0.54, sodium_mg: 6, water_g: 8.3 },
    portions: [{ label: '1 porcja sucha (80g)', grams: 80, isDefault: true }],
  },

  // Klasyczne polskie pieczywo, wędliny, tłuszcze i dodatki kanapkowe (IŻŻ / USDA)
  {
    id: 'pl_bulka_poznanska', name: 'Bułka poznańska (pszenna)', aliases: ['poznańska', 'poznanska', 'bułka poznańska', 'bulka poznanska', 'bułka', 'bulka'],
    category: 'bakery', kcal: 274, p: 8.1, c: 56.5, sug: 2.4, fib: 2.3, f: 1.8, sat: 0.4, salt: 1.2,
    micros: { iron_mg: 1.8, calcium_mg: 35, magnesium_mg: 22, potassium_mg: 120, vitamin_b1_mg: 0.15, vitamin_b3_mg: 1.7, sodium_mg: 480, water_g: 31.0 },
    portions: [{ label: '1 bułka (75g)', grams: 75, isDefault: true }, { label: '1/2 bułki (38g)', grams: 38 }, { label: '2 bułki (150g)', grams: 150 }],
  },
  {
    id: 'pl_chleb_zytni', name: 'Chleb żytni (razowy)', aliases: ['chleb', 'chleb żytni', 'chleb zytni', 'chleb razowy', 'chleb pszenno żytni', 'kromka chleba'],
    category: 'bakery', kcal: 223, p: 5.6, c: 45.6, sug: 2.8, fib: 8.4, f: 1.7, sat: 0.3, salt: 1.25,
    micros: { magnesium_mg: 48, iron_mg: 2.3, potassium_mg: 240, phosphorus_mg: 155, zinc_mg: 1.3, vitamin_b1_mg: 0.18, sodium_mg: 500, water_g: 41.0 },
    portions: [{ label: '1 kromka (35g)', grams: 35, isDefault: true }, { label: '2 kromki (70g)', grams: 70 }, { label: '3 kromki (105g)', grams: 105 }],
  },
  {
    id: 'pl_szynka_sopocka', name: 'Szynka sopocka (polędwica wędzona)', aliases: ['szynka sopocka', 'polędwica sopocka', 'poledwica sopocka', 'sopocka', 'szynka wieprzowa', 'szynka'],
    category: 'meat_poultry', kcal: 145, p: 20.5, c: 1.0, sug: 0.6, fib: 0, f: 6.5, sat: 2.4, salt: 2.3,
    micros: { vitamin_b1_mg: 0.55, vitamin_b3_mg: 4.5, vitamin_b6_mg: 0.38, vitamin_b12_ug: 0.9, zinc_mg: 2.1, iron_mg: 1.1, potassium_mg: 310, phosphorus_mg: 230, selenium_ug: 28, sodium_mg: 920, water_g: 69.0 },
    portions: [{ label: '1 plaster (20g)', grams: 20 }, { label: '2 plastry (40g)', grams: 40, isDefault: true }, { label: '3 plastry (60g)', grams: 60 }],
  },
  {
    id: 'pl_szynka_drobiowa', name: 'Szynka z piersi kurczaka / indyka', aliases: ['szynka z kurczaka', 'szynka z indyka', 'szynka drobiowa', 'polędwica z indyka', 'wędlina drobiowa'],
    category: 'meat_poultry', kcal: 102, p: 19.2, c: 1.2, sug: 0.8, fib: 0, f: 2.2, sat: 0.7, salt: 2.1,
    micros: { vitamin_b3_mg: 6.5, vitamin_b6_mg: 0.42, vitamin_b12_ug: 0.4, potassium_mg: 285, phosphorus_mg: 215, selenium_ug: 24, zinc_mg: 1.1, sodium_mg: 840, water_g: 74.5 },
    portions: [{ label: '1 plaster (20g)', grams: 20 }, { label: '2 plastry (40g)', grams: 40, isDefault: true }, { label: '3 plastry (60g)', grams: 60 }],
  },
  {
    id: 'pl_boczek_wedzony', name: 'Boczek (wędzony parzony)', aliases: ['boczek', 'boczek wędzony', 'bekon'],
    category: 'meat_poultry', cooking_category: 'pork_loin', kcal: 330, p: 14.5, c: 0.8, sug: 0.4, fib: 0, f: 30.0, sat: 11.5, salt: 2.5,
    micros: { vitamin_b1_mg: 0.35, vitamin_b3_mg: 3.8, vitamin_b12_ug: 0.8, zinc_mg: 1.9, phosphorus_mg: 170, potassium_mg: 230, selenium_ug: 22, sodium_mg: 1000, water_g: 52.0 },
    portions: [{ label: '1 plaster (20g)', grams: 20, isDefault: true }, { label: '2 plastry (40g)', grams: 40 }, { label: '50g', grams: 50 }],
  },
  {
    id: 'pl_maslo_ekstra', name: 'Masło (ekstra 82%)', aliases: ['masło', 'maslo', 'masło ekstra', 'maslo ekstra', 'masełko'],
    category: 'fats_oils', kcal: 748, p: 0.7, c: 0.7, sug: 0.7, fib: 0, f: 82.5, sat: 53.0, salt: 0.03,
    micros: { vitamin_a_ug: 684, vitamin_d_ug: 0.9, vitamin_e_mg: 2.3, vitamin_k_ug: 7.0, calcium_mg: 24, potassium_mg: 24, sodium_mg: 11, water_g: 15.8 },
    portions: [{ label: 'Cienko / 1 łyżeczka (5g)', grams: 5 }, { label: '1 kawałek / porcja (10g)', grams: 10, isDefault: true }, { label: 'Grubo (15g)', grams: 15 }, { label: '1 łyżka (20g)', grams: 20 }],
  },
  {
    id: 'pl_oliwa', name: 'Oliwa (z oliwek Extra Virgin)', aliases: ['oliwa', 'oliwa z oliwek'],
    category: 'fats_oils', kcal: 884, p: 0, c: 0, sug: 0, fib: 0, f: 100.0, sat: 13.8, salt: 0,
    micros: { vitamin_e_mg: 14.35, vitamin_k_ug: 60.2, iron_mg: 0.56, potassium_mg: 1, sodium_mg: 2, water_g: 0 },
    portions: [{ label: '1 łyżeczka (5g)', grams: 5 }, { label: '1 łyżka (10g)', grams: 10, isDefault: true }, { label: '2 łyżki (20g)', grams: 20 }],
  },
  {
    id: 'pl_olej_rzepakowy', name: 'Olej (rzepakowy)', aliases: ['olej', 'olej roślinny', 'olej słonecznikowy'],
    category: 'fats_oils', kcal: 884, p: 0, c: 0, sug: 0, fib: 0, f: 100.0, sat: 7.4, salt: 0,
    micros: { vitamin_e_mg: 17.5, vitamin_k_ug: 71.3, sodium_mg: 0, water_g: 0 },
    portions: [{ label: '1 łyżeczka (5g)', grams: 5 }, { label: '1 łyżka (10g)', grams: 10, isDefault: true }],
  },
  {
    id: 'pl_ser_gouda', name: 'Ser żółty (Gouda)', aliases: ['ser żółty', 'ser zolty', 'ser gouda', 'gouda', 'ser edamski', 'ser cheddar', 'ser'],
    category: 'dairy', kcal: 356, p: 24.9, c: 2.2, sug: 0.5, fib: 0, f: 27.4, sat: 17.6, salt: 2.0,
    micros: { calcium_mg: 700, phosphorus_mg: 546, vitamin_a_ug: 165, vitamin_b12_ug: 1.54, vitamin_b2_mg: 0.33, zinc_mg: 3.9, selenium_ug: 14.5, potassium_mg: 121, sodium_mg: 819, water_g: 41.5 },
    portions: [{ label: '1 plaster (22g)', grams: 22, isDefault: true }, { label: '2 plastry (44g)', grams: 44 }, { label: '30g', grams: 30 }],
  },
  {
    id: 'pl_serek_smietankowy', name: 'Serek śmietankowy (do smarowania)', aliases: ['serek śmietankowy', 'serek smietankowy', 'serek kremowy', 'serek kanapkowy'],
    category: 'dairy', kcal: 245, p: 6.2, c: 3.8, sug: 3.5, fib: 0, f: 23.0, sat: 15.2, salt: 0.85,
    micros: { calcium_mg: 98, vitamin_a_ug: 230, vitamin_b2_mg: 0.19, phosphorus_mg: 105, potassium_mg: 130, sodium_mg: 340, water_g: 65.0 },
    portions: [{ label: '1 łyżeczka (10g)', grams: 10 }, { label: '1 porcja na kanapkę (20g)', grams: 20, isDefault: true }, { label: '30g', grams: 30 }],
  },
  {
    id: 'pl_majonez', name: 'Majonez (klasyczny)', aliases: ['majonez'],
    category: 'sauces_condiments', kcal: 680, p: 1.0, c: 2.2, sug: 1.8, fib: 0, f: 74.0, sat: 6.5, salt: 1.25,
    micros: { vitamin_e_mg: 11.5, vitamin_k_ug: 65, sodium_mg: 500, potassium_mg: 20, water_g: 21.0 },
    portions: [{ label: '1 łyżeczka (8g)', grams: 8 }, { label: '1 łyżka (15g)', grams: 15, isDefault: true }, { label: '2 łyżki (30g)', grams: 30 }],
  },
  {
    id: 'pl_ketchup', name: 'Ketchup (pomidorowy)', aliases: ['ketchup', 'keczup'],
    category: 'sauces_condiments', kcal: 101, p: 1.2, c: 24.5, sug: 21.0, fib: 0.5, f: 0.2, sat: 0.0, salt: 2.1,
    micros: { potassium_mg: 315, vitamin_c_mg: 5, vitamin_a_ug: 26, sodium_mg: 850, water_g: 70.0 },
    portions: [{ label: '1 łyżka (15g)', grams: 15, isDefault: true }, { label: '2 łyżki (30g)', grams: 30 }],
  },
  {
    id: 'pl_musztarda', name: 'Musztarda (sarepska / stołowa)', aliases: ['musztarda'],
    category: 'sauces_condiments', kcal: 95, p: 4.5, c: 7.5, sug: 4.5, fib: 3.3, f: 4.8, sat: 0.3, salt: 2.4,
    micros: { selenium_ug: 32, magnesium_mg: 48, potassium_mg: 150, sodium_mg: 960, water_g: 80.0 },
    portions: [{ label: '1 łyżeczka (10g)', grams: 10, isDefault: true }, { label: '1 łyżka (20g)', grams: 20 }],
  },
  {
    id: 'pl_pomidor', name: 'Pomidor (świeży)', aliases: ['pomidor', 'pomidory', 'pomidorek', 'pomidorki koktajlowe'],
    category: 'vegetables', kcal: 18, p: 0.9, c: 3.9, sug: 2.6, fib: 1.2, f: 0.2, sat: 0.0, salt: 0.01,
    micros: { vitamin_c_mg: 13.7, vitamin_a_ug: 42, vitamin_k_ug: 7.9, potassium_mg: 237, vitamin_b9_ug: 15, magnesium_mg: 11, sodium_mg: 5, water_g: 94.5 },
    portions: [{ label: '2 plastry (30g)', grams: 30 }, { label: '1/2 pomidora (75g)', grams: 75 }, { label: '1 średni pomidor (150g)', grams: 150, isDefault: true }],
  },
  {
    id: 'pl_ogorek', name: 'Ogórek (świeży, zielony)', aliases: ['ogórek', 'ogorek', 'ogórek świeży', 'ogórek szklarniowy'],
    category: 'vegetables', kcal: 15, p: 0.7, c: 3.6, sug: 1.7, fib: 0.5, f: 0.1, sat: 0.0, salt: 0.01,
    micros: { vitamin_k_ug: 16.4, vitamin_c_mg: 2.8, potassium_mg: 147, magnesium_mg: 13, calcium_mg: 16, sodium_mg: 2, water_g: 95.2 },
    portions: [{ label: '4 plastry (30g)', grams: 30, isDefault: true }, { label: '1/2 ogórka (90g)', grams: 90 }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_ogorek_kiszony', name: 'Ogórek kiszony', aliases: ['ogórek kiszony', 'ogorek kiszony', 'ogórki kiszone'],
    category: 'vegetables', kcal: 12, p: 0.6, c: 2.1, sug: 0.8, fib: 1.0, f: 0.2, sat: 0.0, salt: 1.9,
    micros: { vitamin_k_ug: 40, vitamin_c_mg: 3.0, potassium_mg: 110, calcium_mg: 28, sodium_mg: 760, water_g: 94.5 },
    portions: [{ label: '1 sztuka (60g)', grams: 60, isDefault: true }, { label: '2 sztuki (120g)', grams: 120 }],
  },
  {
    id: 'pl_jajko', name: 'Jajko (kurze, klasa M/L)', aliases: ['jajko', 'jajka', 'jajo'],
    category: 'eggs', cooking_category: 'eggs', kcal: 143, p: 12.6, c: 0.7, sug: 0.4, fib: 0, f: 9.5, sat: 3.1, salt: 0.35,
    micros: { vitamin_b12_ug: 0.89, vitamin_d_ug: 2.0, vitamin_a_ug: 160, vitamin_b2_mg: 0.457, vitamin_b5_mg: 1.53, selenium_ug: 30.7, phosphorus_mg: 198, iron_mg: 1.75, zinc_mg: 1.29, potassium_mg: 138, calcium_mg: 56, sodium_mg: 142, water_g: 76.2 },
    portions: [{ label: '1 jajko (56g)', grams: 56 }, { label: '2 jajka (112g)', grams: 112, isDefault: true }, { label: '3 jajka (168g)', grams: 168 }],
  },
  {
    id: 'pl_platki_owsiane', name: 'Płatki owsiane (górskie)', aliases: ['płatki owsiane', 'platki owsiane', 'owsianka'],
    category: 'grains_pasta', cooking_category: 'oats', kcal: 379, p: 13.2, c: 67.7, sug: 1.0, fib: 10.1, f: 6.5, sat: 1.1, salt: 0.01,
    micros: { magnesium_mg: 138, phosphorus_mg: 410, potassium_mg: 362, iron_mg: 4.25, zinc_mg: 3.64, vitamin_b1_mg: 0.46, vitamin_b5_mg: 1.12, copper_mg: 0.39, sodium_mg: 6, water_g: 10.8 },
    portions: [{ label: '1 łyżka (10g)', grams: 10 }, { label: '1 porcja (60g)', grams: 60, isDefault: true }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_mleko_2', name: 'Mleko (krowie 2%)', aliases: ['mleko', 'mleko 2%'],
    category: 'dairy', kcal: 50, p: 3.3, c: 4.8, sug: 4.8, fib: 0, f: 2.0, sat: 1.25, salt: 0.12,
    micros: { calcium_mg: 120, vitamin_b12_ug: 0.53, vitamin_b2_mg: 0.185, phosphorus_mg: 92, potassium_mg: 140, vitamin_a_ug: 55, sodium_mg: 47, water_g: 89.2 },
    portions: [{ label: 'Do kawy (50ml)', grams: 50 }, { label: '1 szklanka (250ml)', grams: 250, isDefault: true }],
  },
  {
    id: 'pl_banan', name: 'Banan (świeży, bez skórki)', aliases: ['banan', 'banany'],
    category: 'fruits', kcal: 89, p: 1.1, c: 22.8, sug: 12.2, fib: 2.6, f: 0.3, sat: 0.1, salt: 0.0,
    micros: { potassium_mg: 358, vitamin_b6_mg: 0.367, vitamin_c_mg: 8.7, magnesium_mg: 27, vitamin_b9_ug: 20, sodium_mg: 1, water_g: 74.9 },
    portions: [{ label: '1 średni banan (120g)', grams: 120, isDefault: true }, { label: '1/2 banana (60g)', grams: 60 }],
  },
  {
    id: 'pl_jablko', name: 'Jabłko (świeże)', aliases: ['jabłko', 'jablko', 'jabłka'],
    category: 'fruits', kcal: 52, p: 0.3, c: 13.8, sug: 10.4, fib: 2.4, f: 0.2, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 4.6, potassium_mg: 107, vitamin_k_ug: 2.2, magnesium_mg: 5, sodium_mg: 1, water_g: 85.6 },
    portions: [{ label: '1 średnie jabłko (180g)', grams: 180, isDefault: true }],
  },

  // Dodatkowe codzienne polskie braki wykryte w symulacji 30 dni
  {
    id: 'pl_jogurt_naturalny', name: 'Jogurt naturalny (2%)', aliases: ['jogurt naturalny', 'jogurt'],
    category: 'dairy', kcal: 61, p: 4.3, c: 5.0, sug: 4.8, fib: 0, f: 2.5, sat: 1.6, salt: 0.12,
    micros: { calcium_mg: 140, phosphorus_mg: 110, potassium_mg: 155, vitamin_b12_ug: 0.5, vitamin_b2_mg: 0.2, sodium_mg: 50, water_g: 87.5 },
    portions: [{ label: '1 kubek (180g)', grams: 180, isDefault: true }, { label: '1 łyżka (25g)', grams: 25 }],
  },
  {
    id: 'pl_smietana_18', name: 'Śmietana 18%', aliases: ['śmietana', 'smietana', 'śmietana 18'],
    category: 'dairy', kcal: 186, p: 2.5, c: 3.6, sug: 3.5, fib: 0, f: 18.0, sat: 11.5, salt: 0.1,
    micros: { calcium_mg: 90, vitamin_a_ug: 165, phosphorus_mg: 70, potassium_mg: 110, sodium_mg: 38, water_g: 75.0 },
    portions: [{ label: '1 łyżka (20g)', grams: 20, isDefault: true }, { label: '2 łyżki (40g)', grams: 40 }],
  },
  {
    id: 'pl_maslanka', name: 'Maślanka (naturalna)', aliases: ['maślanka', 'maslanka'],
    category: 'dairy', kcal: 46, p: 3.4, c: 4.8, sug: 4.8, fib: 0, f: 1.4, sat: 0.9, salt: 0.12,
    micros: { calcium_mg: 115, potassium_mg: 150, vitamin_b12_ug: 0.4, sodium_mg: 48, water_g: 90.0 },
    portions: [{ label: '1 szklanka (250ml)', grams: 250, isDefault: true }],
  },
  {
    id: 'pl_chleb_tostowy', name: 'Chleb tostowy (pszenny)', aliases: ['chleb tostowy', 'tost', 'tosty'],
    category: 'bakery', kcal: 266, p: 8.6, c: 49.5, sug: 4.2, fib: 2.7, f: 3.5, sat: 0.7, salt: 1.25,
    micros: { iron_mg: 1.8, calcium_mg: 45, potassium_mg: 120, magnesium_mg: 22, sodium_mg: 500, water_g: 35.0 },
    portions: [{ label: '1 kromka (28g)', grams: 28 }, { label: '2 kromki (56g)', grams: 56, isDefault: true }],
  },
  {
    id: 'pl_tortilla_wrap', name: 'Tortilla pszenna (wrap)', aliases: ['tortilla', 'wrap', 'placek tortilla'],
    category: 'bakery', kcal: 312, p: 8.3, c: 51.0, sug: 2.8, fib: 3.1, f: 7.8, sat: 2.8, salt: 1.6,
    micros: { iron_mg: 2.1, calcium_mg: 90, potassium_mg: 140, sodium_mg: 640, water_g: 30.0 },
    portions: [{ label: '1 placek (62g)', grams: 62, isDefault: true }],
  },
  {
    id: 'pl_ryz_bialy', name: 'Ryż biały (suchy)', aliases: ['ryż', 'ryz', 'ryż biały', 'ryz bialy', 'ryż jaśminowy', 'ryż basmati'],
    category: 'grains_pasta', cooking_category: 'rice_white', kcal: 358, p: 6.7, c: 79.0, sug: 0.1, fib: 1.3, f: 0.6, sat: 0.2, salt: 0.01,
    micros: { magnesium_mg: 25, phosphorus_mg: 115, potassium_mg: 115, selenium_ug: 15.1, vitamin_b1_mg: 0.07, vitamin_b3_mg: 1.6, sodium_mg: 5, water_g: 12.0 },
    portions: [{ label: '1/2 woreczka (50g)', grams: 50 }, { label: '1 woreczek (100g)', grams: 100, isDefault: true }],
  },
  {
    id: 'pl_makaron_pszenny', name: 'Makaron pszenny (suchy)', aliases: ['makaron', 'spaghetti', 'penne', 'makaron świderki'],
    category: 'grains_pasta', cooking_category: 'pasta', kcal: 357, p: 12.5, c: 71.0, sug: 2.7, fib: 3.2, f: 1.5, sat: 0.3, salt: 0.02,
    micros: { magnesium_mg: 53, phosphorus_mg: 189, potassium_mg: 223, iron_mg: 1.3, zinc_mg: 1.4, selenium_ug: 26, sodium_mg: 6, water_g: 10.5 },
    portions: [{ label: '1 porcja sucha (80g)', grams: 80, isDefault: true }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_sos_pomidorowy', name: 'Sos pomidorowy (passata)', aliases: ['sos pomidorowy', 'passata', 'przecier pomidorowy'],
    category: 'sauces_condiments', kcal: 32, p: 1.5, c: 5.5, sug: 4.2, fib: 1.6, f: 0.3, sat: 0.0, salt: 0.65,
    micros: { potassium_mg: 320, vitamin_c_mg: 12, vitamin_a_ug: 45, sodium_mg: 260, water_g: 90.0 },
    portions: [{ label: '1 porcja (100g)', grams: 100, isDefault: true }, { label: '2 łyżki (40g)', grams: 40 }],
  },
  {
    id: 'pl_parmezan', name: 'Ser Parmezan (tarty)', aliases: ['parmezan', 'parmigiano', 'grana padano'],
    category: 'dairy', kcal: 420, p: 38.0, c: 3.2, sug: 0.8, fib: 0, f: 28.5, sat: 17.5, salt: 1.9,
    micros: { calcium_mg: 1184, phosphorus_mg: 694, zinc_mg: 4.2, vitamin_b12_ug: 2.3, vitamin_a_ug: 250, sodium_mg: 760, water_g: 29.0 },
    portions: [{ label: '1 łyżka (10g)', grams: 10 }, { label: '1 porcja (20g)', grams: 20, isDefault: true }],
  },
  {
    id: 'pl_kabanosy', name: 'Kabanosy (klasyczne)', aliases: ['kabanosy', 'kabanos'],
    category: 'meat_poultry', kcal: 485, p: 24.0, c: 2.0, sug: 1.0, fib: 0, f: 42.0, sat: 16.0, salt: 3.1,
    micros: { vitamin_b1_mg: 0.45, vitamin_b12_ug: 1.2, zinc_mg: 2.8, phosphorus_mg: 260, potassium_mg: 350, sodium_mg: 1240, water_g: 28.0 },
    portions: [{ label: '1 porcja (50g)', grams: 50, isDefault: true }, { label: '1 opakowanie (120g)', grams: 120 }],
  },
  {
    id: 'pl_parowki', name: 'Parówki (klasyczne)', aliases: ['parówki', 'parowki', 'parówka', 'parowka'],
    category: 'meat_poultry', kcal: 245, p: 13.5, c: 1.8, sug: 1.0, fib: 0, f: 20.5, sat: 7.8, salt: 2.0,
    micros: { vitamin_b12_ug: 1.1, zinc_mg: 1.8, phosphorus_mg: 170, potassium_mg: 210, sodium_mg: 800, water_g: 62.0 },
    portions: [{ label: '1 sztuka (45g)', grams: 45 }, { label: '2 sztuki (90g)', grams: 90, isDefault: true }],
  },
  {
    id: 'pl_tunczyk', name: 'Tuńczyk w sosie własnym', aliases: ['tuńczyk', 'tunczyk'],
    category: 'fish_seafood', kcal: 108, p: 24.0, c: 0, sug: 0, fib: 0, f: 1.1, sat: 0.3, salt: 1.1,
    micros: { selenium_ug: 80, vitamin_b12_ug: 2.5, vitamin_b3_mg: 10, vitamin_d_ug: 2.0, potassium_mg: 240, phosphorus_mg: 200, sodium_mg: 440, water_g: 73.0 },
    portions: [{ label: '1 mała puszka po odsączeniu (120g)', grams: 120, isDefault: true }],
  },
  {
    id: 'pl_hummus', name: 'Hummus (klasyczny)', aliases: ['hummus', 'humus'],
    category: 'legumes_nuts', kcal: 245, p: 7.2, c: 15.0, sug: 1.2, fib: 5.5, f: 17.5, sat: 2.3, salt: 1.1,
    micros: { magnesium_mg: 60, iron_mg: 2.2, potassium_mg: 230, phosphorus_mg: 150, vitamin_b9_ug: 70, sodium_mg: 440, water_g: 58.0 },
    portions: [{ label: '2 łyżki (40g)', grams: 40, isDefault: true }, { label: '1/2 opakowania (100g)', grams: 100 }],
  },
  {
    id: 'pl_kawa_czarna', name: 'Kawa czarna (napar)', aliases: ['kawa', 'kawa czarna', 'americano', 'espresso'],
    category: 'beverages', kcal: 2, p: 0.1, c: 0, sug: 0, fib: 0, f: 0, sat: 0, salt: 0,
    micros: { caffeine_mg: 40, potassium_mg: 49, magnesium_mg: 3, sodium_mg: 2, water_g: 99.4 },
    portions: [{ label: '1 filiżanka (200ml)', grams: 200, isDefault: true }, { label: '1 kubek (300ml)', grams: 300 }],
  },
  {
    id: 'pl_herbata', name: 'Herbata czarna (napar, bez cukru)', aliases: ['herbata', 'herbata czarna', 'herbata zielona'],
    category: 'beverages', kcal: 1, p: 0, c: 0.2, sug: 0, fib: 0, f: 0, sat: 0, salt: 0,
    micros: { caffeine_mg: 20, potassium_mg: 37, sodium_mg: 2, water_g: 99.7 },
    portions: [{ label: '1 kubek (250ml)', grams: 250, isDefault: true }],
  },
  {
    id: 'pl_cukier', name: 'Cukier biały', aliases: ['cukier', 'cukru', 'cukrem'],
    category: 'sweets_snacks', kcal: 400, p: 0, c: 100, sug: 100, fib: 0, f: 0, sat: 0, salt: 0,
    micros: { sodium_mg: 0, water_g: 0 },
    portions: [{ label: '1 łyżeczka (5g)', grams: 5, isDefault: true }, { label: '2 łyżeczki (10g)', grams: 10 }],
  },
  {
    id: 'pl_piers_kurczaka', name: 'Pierś z kurczaka (surowa)', aliases: ['pierś z kurczaka', 'piers z kurczaka', 'kurczak', 'filet z kurczaka'],
    category: 'meat_poultry', cooking_category: 'poultry_breast', kcal: 114, p: 21.5, c: 0, sug: 0, fib: 0, f: 2.6, sat: 0.7, salt: 0.13,
    micros: { vitamin_b3_mg: 11.2, vitamin_b6_mg: 0.6, vitamin_b12_ug: 0.3, potassium_mg: 334, phosphorus_mg: 213, selenium_ug: 22.8, magnesium_mg: 28, zinc_mg: 0.8, sodium_mg: 52, water_g: 74.9 },
    portions: [{ label: '1 filet (200g)', grams: 200, isDefault: true }, { label: '150g', grams: 150 }],
  },

  // Braki podstawowe z audytu QA (napoje, warzywa, zboża i kasze, mięso i ryby, nabiał i dodatki)
  // Napoje
  {
    id: 'pl_woda', name: 'Woda (mineralna / niegazowana)', aliases: ['woda', 'woda mineralna', 'woda niegazowana', 'woda źródlana', 'woda zrodlana', 'kranówka', 'kranowka'],
    category: 'beverages', default_unit: 'ml', kcal: 0, p: 0, c: 0, sug: 0, fib: 0, f: 0, sat: 0, salt: 0,
    micros: { water_g: 100, calcium_mg: 4, magnesium_mg: 1, sodium_mg: 1 },
    portions: [{ label: '1 szklanka (250ml)', grams: 250, isDefault: true }, { label: '1 butelka (500ml)', grams: 500 }, { label: '100ml', grams: 100 }],
  },
  {
    id: 'pl_mleko_32', name: 'Mleko (krowie 3,2%)', aliases: ['mleko 3.2%', 'mleko 3,2%', 'mleko 3.2', 'mleko 3,2', 'mleko pełnotłuste', 'mleko pelnotluste'],
    category: 'dairy', default_unit: 'ml', kcal: 61, p: 3.3, c: 4.8, sug: 4.8, fib: 0, f: 3.2, sat: 2.0, salt: 0.12,
    micros: { calcium_mg: 118, vitamin_b12_ug: 0.45, vitamin_b2_mg: 0.18, vitamin_a_ug: 46, phosphorus_mg: 93, potassium_mg: 140, magnesium_mg: 11, sodium_mg: 45, water_g: 88.1 },
    portions: [{ label: 'Do kawy (50ml)', grams: 50 }, { label: '1 szklanka (250ml)', grams: 250, isDefault: true }, { label: '100ml', grams: 100 }],
  },
  {
    id: 'pl_mleko_15', name: 'Mleko (krowie 1,5%)', aliases: ['mleko 1.5%', 'mleko 1,5%', 'mleko 1.5', 'mleko 1,5', 'mleko półtłuste', 'mleko poltluste'],
    category: 'dairy', default_unit: 'ml', kcal: 46, p: 3.4, c: 4.9, sug: 4.9, fib: 0, f: 1.5, sat: 0.95, salt: 0.12,
    micros: { calcium_mg: 122, vitamin_b12_ug: 0.5, vitamin_b2_mg: 0.185, vitamin_a_ug: 30, phosphorus_mg: 95, potassium_mg: 145, magnesium_mg: 11, sodium_mg: 46, water_g: 89.6 },
    portions: [{ label: 'Do kawy (50ml)', grams: 50 }, { label: '1 szklanka (250ml)', grams: 250, isDefault: true }, { label: '100ml', grams: 100 }],
  },
  {
    id: 'pl_sok_pomaranczowy', name: 'Sok pomarańczowy 100%', aliases: ['sok pomarańczowy', 'sok pomaranczowy', 'sok z pomarańczy', 'sok z pomaranczy', 'sok 100%'],
    category: 'beverages', default_unit: 'ml', kcal: 45, p: 0.7, c: 10.4, sug: 8.4, fib: 0.2, f: 0.2, sat: 0.0, salt: 0.0,
    micros: { vitamin_c_mg: 50, vitamin_b9_ug: 30, vitamin_b1_mg: 0.09, potassium_mg: 200, magnesium_mg: 11, calcium_mg: 11, phosphorus_mg: 17, sodium_mg: 1, water_g: 88.3 },
    portions: [{ label: '1 szklanka (250ml)', grams: 250, isDefault: true }, { label: '1 kartonik (200ml)', grams: 200 }, { label: '100ml', grams: 100 }],
  },
  {
    id: 'pl_napoj_owsiany', name: 'Napój owsiany (niesłodzony)', aliases: ['napój owsiany', 'napoj owsiany', 'mleko owsiane', 'owsiany'],
    category: 'beverages', default_unit: 'ml', kcal: 42, p: 0.8, c: 6.5, sug: 3.3, fib: 0.8, f: 1.3, sat: 0.2, salt: 0.1,
    micros: { calcium_mg: 120, vitamin_d_ug: 0.75, vitamin_b12_ug: 0.38, vitamin_b2_mg: 0.21, potassium_mg: 80, sodium_mg: 40, water_g: 90.0 },
    portions: [{ label: 'Do kawy (50ml)', grams: 50 }, { label: '1 szklanka (250ml)', grams: 250, isDefault: true }, { label: '100ml', grams: 100 }],
  },

  // Warzywa podstawowe
  {
    id: 'pl_ziemniaki', name: 'Ziemniaki (surowe, zwykłe)', aliases: ['ziemniak', 'ziemniaki', 'ziemniaki zwykłe', 'ziemniaki surowe', 'pyry', 'kartofle', 'kartofel'],
    category: 'potatoes', cooking_category: 'potato', kcal: 77, p: 2.0, c: 17.5, sug: 0.8, fib: 2.2, f: 0.1, sat: 0.0, salt: 0.02,
    micros: { potassium_mg: 421, vitamin_c_mg: 19.7, vitamin_b6_mg: 0.295, vitamin_b3_mg: 1.05, vitamin_b9_ug: 16, magnesium_mg: 23, phosphorus_mg: 57, iron_mg: 0.78, calcium_mg: 12, zinc_mg: 0.29, sodium_mg: 6, water_g: 79.3 },
    portions: [{ label: '1 porcja (200g)', grams: 200, isDefault: true }, { label: '1 średni ziemniak (100g)', grams: 100 }, { label: '2 średnie (180g)', grams: 180 }],
  },
  {
    id: 'pl_marchewka', name: 'Marchewka (surowa)', aliases: ['marchew', 'marchewka', 'marchewki'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 41, p: 0.9, c: 9.6, sug: 4.7, fib: 2.8, f: 0.2, sat: 0.0, salt: 0.17,
    micros: { vitamin_a_ug: 835, vitamin_k_ug: 13.2, vitamin_c_mg: 5.9, vitamin_b6_mg: 0.138, vitamin_b9_ug: 19, potassium_mg: 320, calcium_mg: 33, magnesium_mg: 12, phosphorus_mg: 35, iron_mg: 0.3, sodium_mg: 69, water_g: 88.3 },
    portions: [{ label: '1 średnia sztuka (80g)', grams: 80, isDefault: true }, { label: '100g', grams: 100 }, { label: '2 sztuki (160g)', grams: 160 }],
  },
  {
    id: 'pl_brokul', name: 'Brokuł (surowy)', aliases: ['brokuł', 'brokul', 'brokuły', 'brokuly'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 34, p: 2.8, c: 6.6, sug: 1.7, fib: 2.6, f: 0.4, sat: 0.1, salt: 0.08,
    micros: { vitamin_c_mg: 89.2, vitamin_k_ug: 101.6, vitamin_b9_ug: 63, vitamin_a_ug: 31, vitamin_b6_mg: 0.175, potassium_mg: 316, phosphorus_mg: 66, calcium_mg: 47, magnesium_mg: 21, iron_mg: 0.73, zinc_mg: 0.41, sodium_mg: 33, water_g: 89.3 },
    portions: [{ label: '1 porcja (150g)', grams: 150, isDefault: true }, { label: '100g', grams: 100 }, { label: '1 główka (350g)', grams: 350 }],
  },
  {
    id: 'pl_szpinak', name: 'Szpinak (świeży)', aliases: ['szpinak', 'szpinak świeży', 'szpinak swiezy', 'szpinak baby'],
    category: 'vegetables', cooking_category: 'veg_leafy', kcal: 23, p: 2.9, c: 3.6, sug: 0.4, fib: 2.2, f: 0.4, sat: 0.1, salt: 0.2,
    micros: { vitamin_k_ug: 482.9, vitamin_a_ug: 469, vitamin_b9_ug: 194, vitamin_c_mg: 28.1, vitamin_e_mg: 2.03, vitamin_b2_mg: 0.189, potassium_mg: 558, calcium_mg: 99, magnesium_mg: 79, iron_mg: 2.71, phosphorus_mg: 49, zinc_mg: 0.53, sodium_mg: 79, water_g: 91.4 },
    portions: [{ label: '1 garść (30g)', grams: 30, isDefault: true }, { label: '100g', grams: 100 }, { label: '1 opakowanie (125g)', grams: 125 }],
  },
  {
    id: 'pl_kapusta_biala', name: 'Kapusta biała (surowa)', aliases: ['kapusta biała', 'kapusta biala', 'kapusta', 'kapusta świeża', 'kapusta swieza'],
    category: 'vegetables', cooking_category: 'veg_firm', kcal: 25, p: 1.3, c: 5.8, sug: 3.2, fib: 2.5, f: 0.1, sat: 0.0, salt: 0.05,
    micros: { vitamin_c_mg: 36.6, vitamin_k_ug: 76, vitamin_b9_ug: 43, vitamin_b6_mg: 0.124, potassium_mg: 170, calcium_mg: 40, magnesium_mg: 12, phosphorus_mg: 26, iron_mg: 0.47, sodium_mg: 18, water_g: 92.2 },
    portions: [{ label: '1 porcja (100g)', grams: 100, isDefault: true }, { label: '150g', grams: 150 }],
  },

  // Zboża i kasze
  {
    id: 'pl_kasza_gryczana', name: 'Kasza gryczana (sucha)', aliases: ['kasza gryczana', 'gryczana', 'kasza gryczana palona', 'kasza gryczana niepalona'],
    category: 'grains_pasta', cooking_category: 'groats_buckwheat', kcal: 343, p: 13.3, c: 71.5, sug: 1.0, fib: 10.0, f: 3.4, sat: 0.7, salt: 0.0,
    micros: { magnesium_mg: 231, phosphorus_mg: 347, potassium_mg: 460, iron_mg: 2.2, zinc_mg: 2.4, copper_mg: 1.1, vitamin_b1_mg: 0.1, vitamin_b3_mg: 7.0, vitamin_b6_mg: 0.21, vitamin_b9_ug: 30, sodium_mg: 1, water_g: 9.8 },
    portions: [{ label: '1/2 woreczka (50g)', grams: 50 }, { label: '1 porcja sucha (80g)', grams: 80, isDefault: true }, { label: '1 woreczek (100g)', grams: 100 }],
  },
  {
    id: 'pl_kasza_jaglana', name: 'Kasza jaglana (sucha)', aliases: ['kasza jaglana', 'jaglana', 'jaglanka'],
    category: 'grains_pasta', cooking_category: 'groats_millet', kcal: 378, p: 11.0, c: 72.9, sug: 0.2, fib: 8.5, f: 4.2, sat: 0.7, salt: 0.01,
    micros: { magnesium_mg: 114, phosphorus_mg: 285, potassium_mg: 195, iron_mg: 3.0, zinc_mg: 1.68, copper_mg: 0.75, vitamin_b1_mg: 0.42, vitamin_b3_mg: 4.7, vitamin_b6_mg: 0.38, vitamin_b9_ug: 85, sodium_mg: 5, water_g: 8.7 },
    portions: [{ label: '1 porcja sucha (60g)', grams: 60 }, { label: '1 porcja sucha (80g)', grams: 80, isDefault: true }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_kasza_peczak', name: 'Kasza jęczmienna pęczak (sucha)', aliases: ['kasza jęczmienna', 'kasza jeczmienna', 'pęczak', 'peczak', 'kasza pęczak'],
    category: 'grains_pasta', cooking_category: 'groats_barley', kcal: 352, p: 9.9, c: 77.7, sug: 0.8, fib: 15.6, f: 1.2, sat: 0.2, salt: 0.02,
    micros: { magnesium_mg: 79, phosphorus_mg: 221, potassium_mg: 280, iron_mg: 2.5, zinc_mg: 2.13, selenium_ug: 37.7, vitamin_b1_mg: 0.19, vitamin_b3_mg: 4.6, vitamin_b6_mg: 0.26, vitamin_b9_ug: 23, sodium_mg: 9, water_g: 10.1 },
    portions: [{ label: '1/2 woreczka (50g)', grams: 50 }, { label: '1 porcja sucha (80g)', grams: 80, isDefault: true }, { label: '1 woreczek (100g)', grams: 100 }],
  },
  {
    id: 'pl_ryz_brazowy', name: 'Ryż brązowy (suchy)', aliases: ['ryż brązowy', 'ryz brazowy', 'ryż pełnoziarnisty'],
    category: 'grains_pasta', cooking_category: 'rice_brown', kcal: 367, p: 7.5, c: 76.2, sug: 0.7, fib: 3.6, f: 3.2, sat: 0.6, salt: 0.01,
    micros: { magnesium_mg: 116, phosphorus_mg: 311, potassium_mg: 250, selenium_ug: 15, iron_mg: 1.29, zinc_mg: 1.79, vitamin_b1_mg: 0.4, vitamin_b3_mg: 5.1, vitamin_b6_mg: 0.48, sodium_mg: 5, water_g: 11.4 },
    portions: [{ label: '1/2 woreczka (50g)', grams: 50 }, { label: '1 porcja sucha (80g)', grams: 80 }, { label: '1 woreczek (100g)', grams: 100, isDefault: true }],
  },
  {
    id: 'pl_maka_pszenna', name: 'Mąka pszenna typ 500 (uniwersalna)', aliases: ['mąka', 'maka', 'mąka pszenna', 'maka pszenna', 'mąka typ 500', 'mąka tortowa'],
    category: 'grains_pasta', kcal: 348, p: 10.3, c: 72.6, sug: 0.3, fib: 2.7, f: 1.2, sat: 0.2, salt: 0.01,
    micros: { phosphorus_mg: 108, potassium_mg: 107, magnesium_mg: 22, calcium_mg: 15, iron_mg: 1.17, zinc_mg: 0.7, selenium_ug: 33.9, vitamin_b1_mg: 0.12, vitamin_b3_mg: 1.25, vitamin_b9_ug: 26, sodium_mg: 2, water_g: 12.0 },
    portions: [{ label: '1 łyżka (15g)', grams: 15 }, { label: '100g', grams: 100, isDefault: true }, { label: '1 szklanka (140g)', grams: 140 }],
  },
  {
    id: 'pl_chleb_pszenny', name: 'Chleb pszenny / mieszany', aliases: ['chleb pszenny', 'chleb mieszany', 'chleb biały', 'chleb bialy', 'chleb baltonowski'],
    category: 'bakery', kcal: 256, p: 7.8, c: 51.0, sug: 3.0, fib: 3.2, f: 1.7, sat: 0.4, salt: 1.2,
    micros: { iron_mg: 1.6, calcium_mg: 38, magnesium_mg: 26, phosphorus_mg: 105, potassium_mg: 135, zinc_mg: 0.9, vitamin_b1_mg: 0.16, vitamin_b3_mg: 1.6, sodium_mg: 480, water_g: 36.0 },
    portions: [{ label: '1 kromka (35g)', grams: 35, isDefault: true }, { label: '2 kromki (70g)', grams: 70 }, { label: '100g', grams: 100 }],
  },

  // Mięso i ryby
  {
    id: 'pl_losos', name: 'Łosoś świeży (filet, surowy)', aliases: ['łosoś', 'losos', 'łosoś świeży', 'losos swiezy', 'filet z łososia'],
    category: 'fish_seafood', cooking_category: 'fish_fatty', kcal: 208, p: 20.4, c: 0, sug: 0, fib: 0, f: 13.4, sat: 3.1, salt: 0.15,
    micros: { vitamin_d_ug: 11.1, vitamin_b12_ug: 3.2, vitamin_b6_mg: 0.65, vitamin_b3_mg: 8.6, vitamin_b5_mg: 1.6, vitamin_e_mg: 1.1, selenium_ug: 36.5, potassium_mg: 363, phosphorus_mg: 240, magnesium_mg: 27, calcium_mg: 9, iron_mg: 0.34, sodium_mg: 59, water_g: 64.9 },
    portions: [{ label: '1 filet (150g)', grams: 150, isDefault: true }, { label: '100g', grams: 100 }, { label: '200g', grams: 200 }],
  },
  {
    id: 'pl_dorsz', name: 'Dorsz świeży (filet, surowy)', aliases: ['dorsz', 'dorsz świeży', 'dorsz swiezy', 'filet z dorsza'],
    category: 'fish_seafood', cooking_category: 'fish_lean', kcal: 82, p: 17.8, c: 0, sug: 0, fib: 0, f: 0.7, sat: 0.1, salt: 0.14,
    micros: { vitamin_b12_ug: 0.91, vitamin_d_ug: 0.9, vitamin_b6_mg: 0.245, vitamin_b3_mg: 2.06, selenium_ug: 33.1, phosphorus_mg: 203, potassium_mg: 413, magnesium_mg: 32, calcium_mg: 16, iron_mg: 0.38, zinc_mg: 0.45, sodium_mg: 54, water_g: 81.2 },
    portions: [{ label: '1 filet (150g)', grams: 150, isDefault: true }, { label: '100g', grams: 100 }, { label: '200g', grams: 200 }],
  },
  {
    id: 'pl_piers_indyka', name: 'Pierś z indyka (surowa)', aliases: ['pierś z indyka', 'piers z indyka', 'filet z indyka', 'indyk'],
    category: 'meat_poultry', cooking_category: 'turkey_breast', kcal: 111, p: 23.7, c: 0, sug: 0, fib: 0, f: 1.5, sat: 0.4, salt: 0.11,
    micros: { vitamin_b3_mg: 9.6, vitamin_b6_mg: 0.74, vitamin_b12_ug: 0.7, selenium_ug: 25.0, phosphorus_mg: 215, potassium_mg: 280, magnesium_mg: 29, zinc_mg: 1.25, iron_mg: 0.65, sodium_mg: 45, water_g: 74.0 },
    portions: [{ label: '1 filet (150g)', grams: 150, isDefault: true }, { label: '100g', grams: 100 }, { label: '200g', grams: 200 }],
  },
  {
    id: 'pl_udo_kurczaka', name: 'Udo z kurczaka bez skóry (surowe)', aliases: ['udo z kurczaka', 'udko z kurczaka', 'filet z uda kurczaka', 'udziec z kurczaka'],
    category: 'meat_poultry', cooking_category: 'poultry_thigh_quarter', kcal: 121, p: 19.7, c: 0, sug: 0, fib: 0, f: 4.1, sat: 1.1, salt: 0.21,
    micros: { vitamin_b3_mg: 6.2, vitamin_b6_mg: 0.35, vitamin_b12_ug: 0.44, zinc_mg: 1.85, iron_mg: 0.95, selenium_ug: 19.5, phosphorus_mg: 178, potassium_mg: 245, magnesium_mg: 23, sodium_mg: 86, water_g: 75.5 },
    portions: [{ label: '1 porcja (150g)', grams: 150, isDefault: true }, { label: '100g', grams: 100 }, { label: '200g', grams: 200 }],
  },
  {
    id: 'pl_schab', name: 'Schab wieprzowy (surowy, bez kości)', aliases: ['schab', 'schab surowy', 'schab wieprzowy', 'kotlet schabowy surowy'],
    category: 'meat_poultry', cooking_category: 'pork_loin', kcal: 143, p: 21.0, c: 0, sug: 0, fib: 0, f: 6.4, sat: 2.3, salt: 0.13,
    micros: { vitamin_b1_mg: 0.85, vitamin_b3_mg: 6.5, vitamin_b6_mg: 0.55, vitamin_b12_ug: 0.65, selenium_ug: 32, phosphorus_mg: 225, potassium_mg: 360, zinc_mg: 1.9, iron_mg: 0.8, magnesium_mg: 25, sodium_mg: 50, water_g: 71.5 },
    portions: [{ label: '1 kotlet / plaster (150g)', grams: 150, isDefault: true }, { label: '100g', grams: 100 }, { label: '200g', grams: 200 }],
  },
  {
    id: 'pl_wolowina_mielona', name: 'Wołowina mielona (ok. 15% tłuszczu, surowa)', aliases: ['wołowina mielona', 'wolowina mielona', 'mięso mielone wołowe', 'mieso mielone wolowe', 'mielona wołowina'],
    category: 'meat_poultry', cooking_category: 'beef_ground_medium', kcal: 215, p: 18.6, c: 0, sug: 0, fib: 0, f: 15.0, sat: 5.9, salt: 0.17,
    micros: { vitamin_b12_ug: 2.2, vitamin_b3_mg: 4.8, vitamin_b6_mg: 0.35, iron_mg: 2.1, zinc_mg: 4.6, selenium_ug: 16.5, phosphorus_mg: 175, potassium_mg: 295, magnesium_mg: 19, sodium_mg: 68, water_g: 65.5 },
    portions: [{ label: '1 porcja (150g)', grams: 150, isDefault: true }, { label: '100g', grams: 100 }, { label: '1 opakowanie (400g)', grams: 400 }],
  },

  // Nabiał i dodatki
  {
    id: 'pl_smietana_12', name: 'Śmietana 12%', aliases: ['śmietana 12%', 'smietana 12%', 'śmietana 12'],
    category: 'dairy', kcal: 135, p: 2.7, c: 3.9, sug: 3.8, fib: 0, f: 12.0, sat: 7.7, salt: 0.1,
    micros: { calcium_mg: 98, vitamin_a_ug: 112, phosphorus_mg: 76, potassium_mg: 120, vitamin_b12_ug: 0.3, sodium_mg: 40, water_g: 80.5 },
    portions: [{ label: '1 łyżka (20g)', grams: 20, isDefault: true }, { label: '2 łyżki (40g)', grams: 40 }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_smietana_30', name: 'Śmietanka 30% (kremówka)', aliases: ['śmietana 30%', 'smietana 30%', 'śmietana 30', 'śmietanka 30%', 'śmietanka kremówka', 'kremówka'],
    category: 'dairy', kcal: 292, p: 2.2, c: 3.1, sug: 3.0, fib: 0, f: 30.0, sat: 19.0, salt: 0.08,
    micros: { calcium_mg: 72, vitamin_a_ug: 280, vitamin_d_ug: 0.3, phosphorus_mg: 62, potassium_mg: 92, sodium_mg: 32, water_g: 64.0 },
    portions: [{ label: '1 łyżka (15g)', grams: 15, isDefault: true }, { label: '50g', grams: 50 }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_twarog_tlusty', name: 'Twaróg tłusty (ser biały)', aliases: ['twaróg tłusty', 'twarog tlusty', 'ser biały tłusty'],
    category: 'dairy', kcal: 175, p: 15.8, c: 3.5, sug: 3.5, fib: 0, f: 10.8, sat: 6.8, salt: 0.1,
    micros: { calcium_mg: 90, phosphorus_mg: 205, potassium_mg: 105, vitamin_a_ug: 105, vitamin_b12_ug: 0.85, vitamin_b2_mg: 0.4, zinc_mg: 0.65, sodium_mg: 40, water_g: 69.0 },
    portions: [{ label: '1/2 kostki (125g)', grams: 125, isDefault: true }, { label: '100g', grams: 100 }, { label: '1 kostka (250g)', grams: 250 }],
  },
  {
    id: 'pl_czekolada_gorzka', name: 'Czekolada gorzka 70%', aliases: ['czekolada gorzka', 'czekolada 70%', 'gorzka czekolada', 'czekolada ciemna'],
    category: 'sweets_snacks', kcal: 598, p: 7.8, c: 45.9, sug: 24.0, fib: 10.9, f: 42.6, sat: 24.5, salt: 0.05,
    micros: { iron_mg: 11.9, magnesium_mg: 228, copper_mg: 1.77, zinc_mg: 3.31, phosphorus_mg: 308, potassium_mg: 715, calcium_mg: 73, selenium_ug: 6.8, caffeine_mg: 80, sodium_mg: 20, water_g: 1.4 },
    portions: [{ label: '1 kostka (5g)', grams: 5 }, { label: '2 kostki (10g)', grams: 10 }, { label: '1 pasek / 4 kostki (20g)', grams: 20, isDefault: true }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_siemie_lniane', name: 'Siemię lniane (ziarna)', aliases: ['siemię lniane', 'siemie lniane', 'siemię', 'len'],
    category: 'legumes_nuts', kcal: 534, p: 18.3, c: 28.9, sug: 1.6, fib: 27.3, f: 42.2, sat: 3.7, salt: 0.08,
    micros: { magnesium_mg: 392, phosphorus_mg: 642, potassium_mg: 813, calcium_mg: 255, iron_mg: 5.73, zinc_mg: 4.34, copper_mg: 1.22, selenium_ug: 25.4, vitamin_b1_mg: 1.64, vitamin_b6_mg: 0.47, vitamin_b9_ug: 87, sodium_mg: 30, water_g: 7.0 },
    portions: [{ label: '1 łyżeczka (5g)', grams: 5 }, { label: '1 łyżka (10g)', grams: 10, isDefault: true }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_nasiona_chia', name: 'Nasiona chia', aliases: ['nasiona chia', 'chia', 'szałwia hiszpańska'],
    category: 'legumes_nuts', kcal: 486, p: 16.5, c: 42.1, sug: 0.0, fib: 34.4, f: 30.7, sat: 3.3, salt: 0.04,
    micros: { calcium_mg: 631, phosphorus_mg: 860, magnesium_mg: 335, potassium_mg: 407, iron_mg: 7.72, zinc_mg: 4.58, copper_mg: 0.92, selenium_ug: 55.2, vitamin_b1_mg: 0.62, vitamin_b3_mg: 8.83, sodium_mg: 16, water_g: 5.8 },
    portions: [{ label: '1 łyżeczka (5g)', grams: 5 }, { label: '1 łyżka (12g)', grams: 12, isDefault: true }, { label: '100g', grams: 100 }],
  },
  {
    id: 'pl_ciecierzyca', name: 'Ciecierzyca (gotowana)', aliases: ['ciecierzyca', 'ciecierzyca gotowana', 'cieciorka'],
    category: 'legumes_nuts', kcal: 164, p: 8.9, c: 27.4, sug: 4.8, fib: 7.6, f: 2.6, sat: 0.3, salt: 0.02,
    micros: { vitamin_b9_ug: 172, iron_mg: 2.89, magnesium_mg: 48, phosphorus_mg: 168, potassium_mg: 291, calcium_mg: 49, zinc_mg: 1.53, copper_mg: 0.35, vitamin_b1_mg: 0.12, vitamin_b6_mg: 0.14, sodium_mg: 7, water_g: 60.2 },
    portions: [{ label: '1/2 szklanki (80g)', grams: 80 }, { label: '1 porcja (100g)', grams: 100, isDefault: true }, { label: '1 mała puszka po odsączeniu (150g)', grams: 150 }],
  },
  {
    id: 'pl_fasola_czerwona', name: 'Fasola czerwona (gotowana)', aliases: ['fasola czerwona', 'fasola czerwona gotowana', 'fasola', 'kidney'],
    category: 'legumes_nuts', kcal: 127, p: 8.7, c: 22.8, sug: 0.3, fib: 6.4, f: 0.5, sat: 0.1, salt: 0.01,
    micros: { vitamin_b9_ug: 130, iron_mg: 2.94, magnesium_mg: 45, phosphorus_mg: 142, potassium_mg: 403, calcium_mg: 28, zinc_mg: 1.07, copper_mg: 0.24, vitamin_b1_mg: 0.16, vitamin_b6_mg: 0.12, sodium_mg: 2, water_g: 66.9 },
    portions: [{ label: '1/2 szklanki (90g)', grams: 90 }, { label: '1 porcja (100g)', grams: 100, isDefault: true }, { label: '1 puszka po odsączeniu (240g)', grams: 240 }],
  },
];

const ML_LABEL_RE = /\d+\s*ml\b/i;

const inferDefaultUnit = (s: StapleSeed): 'g' | 'ml' => {
  if (s.default_unit) return s.default_unit;
  const def = s.portions.find((pt) => pt.isDefault) ?? s.portions[0];
  if (s.category === 'beverages' || (def && ML_LABEL_RE.test(def.label))) return 'ml';
  return 'g';
};

const getDefaultPortionGrams = (portions: StapleSeed['portions']): number | undefined => {
  const def = portions.find((pt) => pt.isDefault) ?? portions[0];
  return def?.grams;
};

export const POLISH_STAPLE_PRODUCTS: ReadonlyMap<string, CatalogProduct> = new Map(
  SEEDS.map((s) => {
    const defaultUnit = inferDefaultUnit(s);
    const prod: CatalogProduct = {
      product_id: s.id,
      id: s.id,
      ean: null,
      name: s.name,
      brand: null,
      store: null,
      store_tags: [],
      category: s.category,
      cooking_category: s.cooking_category ?? 'non_cookable',
      package_weight_g: getDefaultPortionGrams(s.portions) ?? 100,
      last_known_price_pln: null,
      per_100g: {
        kcal: s.kcal,
        protein_g: s.p,
        carbs_g: s.c,
        sugars_g: s.sug ?? 0,
        fiber_g: s.fib ?? 0,
        fat_g: s.f,
        saturated_fat_g: s.sat ?? 0,
        salt_g: s.salt ?? 0,
      },
      micronutrients: s.micros,
      micros_source: 'label',
      common_portions: s.portions.map((pt) => ({
        ...pt,
        unit: ML_LABEL_RE.test(pt.label) ? 'ml' : 'g',
      })),
      source: 'usda_sr_legacy',
      is_raw_cookable: !!(s.cooking_category && s.cooking_category !== 'non_cookable'),
      default_unit: defaultUnit,
      aliases: s.aliases,
    };
    return [s.id, prod] as const;
  }),
);

export const POLISH_STAPLE_SEARCH_ENTRIES: readonly SearchIndexEntry[] = SEEDS.map((s) => ({
  id: s.id,
  n: s.name,
  nf: foldPolish([s.name, ...(s.aliases ?? [])].join(' ')),
  s: [],
  c: s.category,
  k: s.kcal,
  p: s.p,
  cb: s.c,
  f: s.f,
  d: '__staple__',
  pw: getDefaultPortionGrams(s.portions),
}));
