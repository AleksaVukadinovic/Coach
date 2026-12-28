// Metric catalogue: one entry per daily value we track.
//   agg:    how many samples in a day become one value
//           sum  – summed per source, then the largest source wins (avoids iPhone + Watch double counting)
//           avg  – mean of all samples
//           min / max – extreme of all samples
//           last – most recent sample of the day
//   better: which direction is an improvement ('up' | 'down' | null) – used for delta colouring
//   hk:     Apple Health export type identifier
//   hae:    metric names sent by the "Health Auto Export" iOS app

export const CATEGORIES = [
  { key: 'activity', label: 'Activity' },
  { key: 'heart', label: 'Heart' },
  { key: 'sleep', label: 'Sleep' },
  { key: 'body', label: 'Body' }, // shown in the Profile section, not as metric cards
  { key: 'nutrition', label: 'Nutrition' },
  { key: 'mind', label: 'Mind' },
];

export const METRICS = [
  { key: 'steps', label: 'Steps', unit: 'steps', category: 'activity', agg: 'sum', better: 'up', decimals: 0, hk: 'HKQuantityTypeIdentifierStepCount', hae: ['step_count'] },
  { key: 'distance', label: 'Walk + run distance', unit: 'km', category: 'activity', agg: 'sum', better: 'up', decimals: 1, hk: 'HKQuantityTypeIdentifierDistanceWalkingRunning', hae: ['walking_running_distance'] },
  { key: 'active_energy', label: 'Active energy', unit: 'kcal', category: 'activity', agg: 'sum', better: 'up', decimals: 0, hk: 'HKQuantityTypeIdentifierActiveEnergyBurned', hae: ['active_energy'] },
  { key: 'basal_energy', label: 'Resting energy', unit: 'kcal', category: 'activity', agg: 'sum', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierBasalEnergyBurned', hae: ['basal_energy_burned'] },
  { key: 'exercise_min', label: 'Exercise', unit: 'min', category: 'activity', agg: 'sum', better: 'up', decimals: 0, hk: 'HKQuantityTypeIdentifierAppleExerciseTime', hae: ['apple_exercise_time'] },
  { key: 'stand_hours', label: 'Stand hours', unit: 'h', category: 'activity', agg: 'sum', better: 'up', decimals: 0, hk: null, hae: ['apple_stand_hour'] },
  { key: 'flights', label: 'Flights climbed', unit: 'floors', category: 'activity', agg: 'sum', better: 'up', decimals: 0, hk: 'HKQuantityTypeIdentifierFlightsClimbed', hae: ['flights_climbed'] },

  { key: 'resting_hr', label: 'Resting heart rate', unit: 'bpm', category: 'heart', agg: 'avg', better: 'down', decimals: 0, hk: 'HKQuantityTypeIdentifierRestingHeartRate', hae: ['resting_heart_rate'] },
  { key: 'hrv', label: 'HRV (SDNN)', unit: 'ms', category: 'heart', agg: 'avg', better: 'up', decimals: 0, hk: 'HKQuantityTypeIdentifierHeartRateVariabilitySDNN', hae: ['heart_rate_variability'] },
  { key: 'hrv_rmssd', label: 'HRV (RMSSD, Garmin)', unit: 'ms', category: 'heart', agg: 'avg', better: 'up', decimals: 0 },
  { key: 'body_battery', label: 'Body Battery (peak)', unit: '', category: 'heart', agg: 'max', better: 'up', decimals: 0 },
  { key: 'walking_hr', label: 'Walking heart rate', unit: 'bpm', category: 'heart', agg: 'avg', better: 'down', decimals: 0, hk: 'HKQuantityTypeIdentifierWalkingHeartRateAverage', hae: ['walking_heart_rate_average'] },
  { key: 'hr_avg', label: 'Heart rate (avg)', unit: 'bpm', category: 'heart', agg: 'avg', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierHeartRate', hae: ['heart_rate'], haeField: 'Avg' },
  { key: 'hr_max', label: 'Heart rate (max)', unit: 'bpm', category: 'heart', agg: 'max', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierHeartRate', hae: ['heart_rate'], haeField: 'Max' },
  { key: 'vo2max', label: 'VO₂ max', unit: 'ml/kg·min', category: 'heart', agg: 'avg', better: 'up', decimals: 1, hk: 'HKQuantityTypeIdentifierVO2Max', hae: ['vo2_max'] },
  { key: 'spo2', label: 'Blood oxygen', unit: '%', category: 'heart', agg: 'avg', better: 'up', decimals: 1, hk: 'HKQuantityTypeIdentifierOxygenSaturation', hae: ['blood_oxygen_saturation'] },
  { key: 'resp_rate', label: 'Respiratory rate', unit: 'br/min', category: 'heart', agg: 'avg', better: null, decimals: 1, hk: 'HKQuantityTypeIdentifierRespiratoryRate', hae: ['respiratory_rate'] },

  { key: 'sleep_total', label: 'Sleep', unit: 'h', category: 'sleep', agg: 'sleep', better: 'up', decimals: 1 },
  { key: 'sleep_deep', label: 'Deep sleep', unit: 'h', category: 'sleep', agg: 'sleep', better: 'up', decimals: 1 },
  { key: 'sleep_rem', label: 'REM sleep', unit: 'h', category: 'sleep', agg: 'sleep', better: 'up', decimals: 1 },
  { key: 'sleep_core', label: 'Core sleep', unit: 'h', category: 'sleep', agg: 'sleep', better: null, decimals: 1 },
  { key: 'sleep_awake', label: 'Awake in bed', unit: 'h', category: 'sleep', agg: 'sleep', better: 'down', decimals: 1 },
  { key: 'sleep_in_bed', label: 'Time in bed', unit: 'h', category: 'sleep', agg: 'sleep', better: null, decimals: 1 },

  { key: 'weight', label: 'Weight', unit: 'kg', category: 'body', agg: 'last', better: null, decimals: 1, hk: 'HKQuantityTypeIdentifierBodyMass', hae: ['weight_body_mass'] },
  { key: 'body_fat', label: 'Body fat', unit: '%', category: 'body', agg: 'last', better: 'down', decimals: 1, hk: 'HKQuantityTypeIdentifierBodyFatPercentage', hae: ['body_fat_percentage'] },
  { key: 'lean_mass', label: 'Lean body mass', unit: 'kg', category: 'body', agg: 'last', better: 'up', decimals: 1, hk: 'HKQuantityTypeIdentifierLeanBodyMass', hae: ['lean_body_mass'] },
  { key: 'bmi', label: 'BMI', unit: '', category: 'body', agg: 'last', better: null, decimals: 1, hk: 'HKQuantityTypeIdentifierBodyMassIndex', hae: ['body_mass_index'] },
  { key: 'height', label: 'Height', unit: 'cm', category: 'body', agg: 'last', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierHeight', hae: ['height'] },
  { key: 'waist', label: 'Waist', unit: 'cm', category: 'body', agg: 'last', better: 'down', decimals: 1, hk: 'HKQuantityTypeIdentifierWaistCircumference', hae: ['waist_circumference'] },
  // Tape measurements Apple Health has no type for – entered by hand in the Profile section
  { key: 'chest', label: 'Chest', unit: 'cm', category: 'body', agg: 'last', better: null, decimals: 1, manual: true },
  { key: 'hips', label: 'Hips', unit: 'cm', category: 'body', agg: 'last', better: null, decimals: 1, manual: true },
  { key: 'neck', label: 'Neck', unit: 'cm', category: 'body', agg: 'last', better: null, decimals: 1, manual: true },
  { key: 'arm', label: 'Arm (biceps)', unit: 'cm', category: 'body', agg: 'last', better: 'up', decimals: 1, manual: true },
  { key: 'thigh', label: 'Thigh', unit: 'cm', category: 'body', agg: 'last', better: null, decimals: 1, manual: true },
  { key: 'calf', label: 'Calf', unit: 'cm', category: 'body', agg: 'last', better: null, decimals: 1, manual: true },

  { key: 'calories_in', label: 'Calories eaten', unit: 'kcal', category: 'nutrition', agg: 'sum', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierDietaryEnergyConsumed', hae: ['dietary_energy'] },
  { key: 'protein', label: 'Protein', unit: 'g', category: 'nutrition', agg: 'sum', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierDietaryProtein', hae: ['protein'] },
  { key: 'carbs', label: 'Carbohydrates', unit: 'g', category: 'nutrition', agg: 'sum', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierDietaryCarbohydrates', hae: ['carbohydrates'] },
  { key: 'fat', label: 'Fat', unit: 'g', category: 'nutrition', agg: 'sum', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierDietaryFatTotal', hae: ['total_fat'] },
  { key: 'fiber', label: 'Fiber', unit: 'g', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, hk: 'HKQuantityTypeIdentifierDietaryFiber', hae: ['fiber'] },
  { key: 'sugar', label: 'Sugar', unit: 'g', category: 'nutrition', agg: 'sum', better: 'down', decimals: 0, hk: 'HKQuantityTypeIdentifierDietarySugar', hae: ['dietary_sugar', 'sugar'] },
  { key: 'water', label: 'Water', unit: 'L', category: 'nutrition', agg: 'sum', better: null, decimals: 1, hk: 'HKQuantityTypeIdentifierDietaryWater', hae: ['dietary_water'] },
  { key: 'caffeine', label: 'Caffeine', unit: 'mg', category: 'nutrition', agg: 'sum', better: null, decimals: 0, hk: 'HKQuantityTypeIdentifierDietaryCaffeine', hae: ['caffeine'] },

  // Micronutrients – vitamins & minerals (dv = standard adult Daily Value for reference)
  { key: 'vitamin_a', label: 'Vitamin A', unit: 'µg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'vitamin', dv: 900, hk: 'HKQuantityTypeIdentifierDietaryVitaminA', hae: ['vitamin_a'] },
  { key: 'vitamin_c', label: 'Vitamin C', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'vitamin', dv: 90, hk: 'HKQuantityTypeIdentifierDietaryVitaminC', hae: ['vitamin_c'] },
  { key: 'vitamin_d', label: 'Vitamin D', unit: 'µg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, micro: 'vitamin', dv: 20, hk: 'HKQuantityTypeIdentifierDietaryVitaminD', hae: ['vitamin_d'] },
  { key: 'vitamin_e', label: 'Vitamin E', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, micro: 'vitamin', dv: 15, hk: 'HKQuantityTypeIdentifierDietaryVitaminE', hae: ['vitamin_e'] },
  { key: 'vitamin_k', label: 'Vitamin K', unit: 'µg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'vitamin', dv: 120, hk: 'HKQuantityTypeIdentifierDietaryVitaminK', hae: ['vitamin_k'] },
  { key: 'vitamin_b6', label: 'Vitamin B6', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, micro: 'vitamin', dv: 1.7, hk: 'HKQuantityTypeIdentifierDietaryVitaminB6', hae: ['vitamin_b6'] },
  { key: 'vitamin_b12', label: 'Vitamin B12', unit: 'µg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, micro: 'vitamin', dv: 2.4, hk: 'HKQuantityTypeIdentifierDietaryVitaminB12', hae: ['vitamin_b12'] },
  { key: 'folate', label: 'Folate', unit: 'µg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'vitamin', dv: 400, hk: 'HKQuantityTypeIdentifierDietaryFolate', hae: ['folate'] },
  { key: 'thiamin', label: 'Thiamin (B1)', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 2, micro: 'vitamin', dv: 1.2, hk: 'HKQuantityTypeIdentifierDietaryThiamin', hae: ['thiamin'] },
  { key: 'riboflavin', label: 'Riboflavin (B2)', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 2, micro: 'vitamin', dv: 1.3, hk: 'HKQuantityTypeIdentifierDietaryRiboflavin', hae: ['riboflavin'] },
  { key: 'niacin', label: 'Niacin (B3)', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, micro: 'vitamin', dv: 16, hk: 'HKQuantityTypeIdentifierDietaryNiacin', hae: ['niacin'] },
  { key: 'pantothenic_acid', label: 'Pantothenic acid (B5)', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, micro: 'vitamin', dv: 5, hk: 'HKQuantityTypeIdentifierDietaryPantothenicAcid', hae: ['pantothenic_acid'] },
  { key: 'biotin', label: 'Biotin (B7)', unit: 'µg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'vitamin', dv: 30, hk: 'HKQuantityTypeIdentifierDietaryBiotin', hae: ['biotin'] },
  { key: 'sodium', label: 'Sodium', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'down', decimals: 0, micro: 'mineral', dv: 2300, hk: 'HKQuantityTypeIdentifierDietarySodium', hae: ['sodium'] },
  { key: 'potassium', label: 'Potassium', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'mineral', dv: 4700, hk: 'HKQuantityTypeIdentifierDietaryPotassium', hae: ['potassium'] },
  { key: 'calcium', label: 'Calcium', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'mineral', dv: 1000, hk: 'HKQuantityTypeIdentifierDietaryCalcium', hae: ['calcium'] },
  { key: 'iron', label: 'Iron', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, micro: 'mineral', dv: 18, hk: 'HKQuantityTypeIdentifierDietaryIron', hae: ['iron'] },
  { key: 'magnesium', label: 'Magnesium', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'mineral', dv: 420, hk: 'HKQuantityTypeIdentifierDietaryMagnesium', hae: ['magnesium'] },
  { key: 'zinc', label: 'Zinc', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 1, micro: 'mineral', dv: 11, hk: 'HKQuantityTypeIdentifierDietaryZinc', hae: ['zinc'] },
  { key: 'phosphorus', label: 'Phosphorus', unit: 'mg', category: 'nutrition', agg: 'sum', better: null, decimals: 0, micro: 'mineral', dv: 700, hk: 'HKQuantityTypeIdentifierDietaryPhosphorus', hae: ['phosphorus'] },
  { key: 'selenium', label: 'Selenium', unit: 'µg', category: 'nutrition', agg: 'sum', better: null, decimals: 0, micro: 'mineral', dv: 55, hk: 'HKQuantityTypeIdentifierDietarySelenium', hae: ['selenium'] },
  { key: 'copper', label: 'Copper', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 2, micro: 'mineral', dv: 0.9, hk: 'HKQuantityTypeIdentifierDietaryCopper', hae: ['copper'] },
  { key: 'manganese', label: 'Manganese', unit: 'mg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 2, micro: 'mineral', dv: 2.3, hk: 'HKQuantityTypeIdentifierDietaryManganese', hae: ['manganese'] },
  { key: 'iodine', label: 'Iodine', unit: 'µg', category: 'nutrition', agg: 'sum', better: 'up', decimals: 0, micro: 'mineral', dv: 150, hk: 'HKQuantityTypeIdentifierDietaryIodine', hae: ['iodine'] },
  { key: 'chromium', label: 'Chromium', unit: 'µg', category: 'nutrition', agg: 'sum', better: null, decimals: 0, micro: 'mineral', dv: 35, hk: 'HKQuantityTypeIdentifierDietaryChromium', hae: ['chromium'] },
  { key: 'molybdenum', label: 'Molybdenum', unit: 'µg', category: 'nutrition', agg: 'sum', better: null, decimals: 0, micro: 'mineral', dv: 45, hk: 'HKQuantityTypeIdentifierDietaryMolybdenum', hae: ['molybdenum'] },
  { key: 'chloride', label: 'Chloride', unit: 'mg', category: 'nutrition', agg: 'sum', better: null, decimals: 0, micro: 'mineral', dv: 2300, hk: 'HKQuantityTypeIdentifierDietaryChloride', hae: ['chloride'] },

  { key: 'mindful_min', label: 'Mindful minutes', unit: 'min', category: 'mind', agg: 'sum', better: 'up', decimals: 0, hk: 'HKCategoryTypeIdentifierMindfulSession', hae: ['mindful_minutes'], duration: true },
  { key: 'stress', label: 'Stress (Garmin)', unit: '', category: 'mind', agg: 'avg', better: 'down', decimals: 0 },
];

// Plain-language explanations shown in the app's ⓘ tooltips: what it is, then how to read it.
// General information, not medical advice.
export const INFO = {
  steps: ['Steps counted by your iPhone and Apple Watch (the larger of the two each day, so they aren’t double-counted).', 'A common everyday target is 7,000–10,000 a day. Trends over weeks matter more than any single day.'],
  distance: ['Distance covered walking and running, from steps and stride length, or GPS during outdoor workouts.', 'Useful alongside steps: the same steps cover more ground when you walk faster or run.'],
  active_energy: ['Calories burned by movement on top of what your body uses at rest (the Move ring). Estimated by the Watch from heart rate and motion.', 'Watch estimates can be off by 10–20% in absolute terms but track changes reliably; compare yourself with yourself.'],
  basal_energy: ['Calories your body burns at rest to keep you alive: breathing, circulation, temperature. Estimated from your age, sex, height and weight.', 'Resting + active energy ≈ total daily burn, which is handy when planning a calorie target.'],
  exercise_min: ['Minutes of activity at or above a brisk walk (the Exercise ring), judged from your heart rate and movement.', 'Health guidelines suggest about 150 minutes of moderate activity a week, roughly 22 a day.'],
  stand_hours: ['Hours in which you stood and moved for at least a minute (the Stand ring).', 'Breaking up long sitting spells helps circulation and energy. Apple’s default goal is 12.'],
  flights: ['Flights of stairs climbed, about 3 m (10 ft) of height each, detected by the barometer.', 'An easy way to see how much climbing your days include.'],
  resting_hr: ['Your heart rate while calm and inactive, measured by the Watch through the day.', 'Lower generally means a fitter, well-recovered heart; for many adults it sits between 50 and 80 bpm. A rise of a few bpm over your usual can signal fatigue, stress, illness, alcohol or poor sleep.'],
  hrv: ['Heart rate variability: how much the time between heartbeats varies, measured as SDNN in milliseconds, mostly overnight.', 'Higher usually means your nervous system is relaxed and recovered. It varies a lot between people, so compare with your own baseline: a sustained drop can mean fatigue, stress or getting ill.'],
  hrv_rmssd: ['Garmin’s heart rate variability: the overnight average, measured as RMSSD in milliseconds.', 'Higher usually means better recovered. RMSSD and Apple’s SDNN are different measures, so don’t compare the two numbers; compare each with your own baseline.'],
  body_battery: ['The highest Garmin Body Battery level of the day, 0–100, usually reached when you wake up.', 'Garmin estimates it from HRV, stress, sleep and activity. Peaks that keep falling mean you aren’t recharging fully overnight.'],
  walking_hr: ['Your average heart rate while walking at an easy pace during normal daily life.', 'It falls as cardio fitness improves. A rising trend can mean deconditioning, fatigue or heat.'],
  hr_avg: ['The average of every heart-rate reading taken that day, including workouts.', 'Mostly reflects how active the day was; resting heart rate is the better recovery signal.'],
  hr_max: ['The highest heart rate recorded that day, usually during your hardest effort.', 'Shows how hard your toughest workouts were. A common rough estimate of your maximum is 220 minus age.'],
  vo2max: ['Cardio fitness: the most oxygen your body can use during effort, estimated by the Watch from outdoor walks, runs and hikes.', 'Higher is fitter and strongly linked to long-term health. It improves with regular cardio, especially harder intervals.'],
  spo2: ['Blood oxygen saturation: the share of your red blood cells carrying oxygen, measured from your wrist.', 'Healthy readings are usually 95–100%. Wrist readings are noisy; look at the trend, and see a doctor about persistently low values.'],
  resp_rate: ['Breaths per minute while you sleep.', 'Usually 12–20 and very stable for one person. A noticeable rise above your normal can be an early sign of illness.'],
  sleep_total: ['Time actually asleep (deep + core + REM), not time in bed. Unstaged time from taking the Watch off is ignored.', 'Most adults need 7–9 hours. Sleep is filed under the morning you woke up.'],
  sleep_deep: ['Deep (slow-wave) sleep, the most physically restorative stage: tissue repair, growth hormone, immune function.', 'Typically 10–20% of the night, mostly in the first half. Alcohol and late heavy meals tend to reduce it.'],
  sleep_rem: ['REM sleep, the dreaming stage linked to memory, learning and mood.', 'Typically 20–25% of the night, mostly in the second half, so cutting sleep short cuts REM the most.'],
  sleep_core: ['Core (light) sleep, the stage you spend most of the night in.', 'Usually around half the night. It’s normal and useful sleep, not “bad” sleep.'],
  sleep_awake: ['Time awake after first falling asleep: brief wake-ups, bathroom trips.', 'A few short wake-ups are normal; a lot of awake time usually points to poor sleep quality.'],
  sleep_in_bed: ['Time from going to bed to getting up, asleep or not.', 'Compare with Sleep: the gap is how long it takes you to fall asleep plus time awake.'],
  weight: ['Body weight from your scale or manual entries.', 'Day-to-day swings of 1–2 kg are mostly water and food; judge the trend over weeks.'],
  body_fat: ['The share of your body weight that is fat, usually from a smart scale.', 'Scales are imprecise in absolute terms but fine for trends if you weigh at the same time of day. Hydration affects readings.'],
  lean_mass: ['Everything that isn’t fat: muscle, bone, organs, water.', 'Gaining lean mass while fat stays steady is what a successful strength phase looks like.'],
  fat_mass: ['Fat in kilograms, calculated from weight × body-fat %, on days with both readings.', 'Separates fat loss from water or muscle changes better than weight alone.'],
  bmi: ['Body mass index: weight ÷ height². 18.5–25 is classed as “normal”, 25–30 “overweight”.', 'It can’t tell muscle from fat, so muscular people often read as overweight. Body fat and waist are more telling.'],
  height: ['Your height, from the Health app.', 'Used to calculate BMI and resting energy.'],
  waist: ['Waist circumference, measured around the navel.', 'A good indicator of abdominal fat; a falling waist with stable weight usually means you’re losing fat and gaining muscle.'],
  chest: ['Chest circumference, measured at nipple height.', 'Tracks upper-body growth over a training phase.'],
  hips: ['Hip circumference at the widest point.', 'Useful with waist for tracking where size changes.'],
  neck: ['Neck circumference just below the larynx.', 'Used in some body-fat estimates (e.g. the US Navy method).'],
  arm: ['Upper-arm circumference at the biceps, relaxed or flexed (keep it consistent).', 'A direct progress marker for arm training.'],
  thigh: ['Thigh circumference midway between hip and knee.', 'Tracks leg growth or, after an injury, how much muscle you’ve regained.'],
  calf: ['Calf circumference at the widest point.', 'Tracks lower-leg muscle.'],
  calories_in: ['Food energy you logged in a nutrition app synced to Health.', 'Only as complete as your logging. Compare with resting + active energy to see your balance.'],
  protein: ['Protein you logged.', 'For building or keeping muscle, 1.6–2.2 g per kg of body weight a day is a common target.'],
  carbs: ['Carbohydrates you logged.', 'Your primary fuel for moderate-to-high intensity training.'],
  fat: ['Total dietary fat you logged.', 'Supports hormone production and absorption of fat-soluble vitamins (A, D, E, K).'],
  fiber: ['Dietary fiber you logged.', 'Supports digestion and satiety; a common daily reference is 28 g.'],
  sugar: ['Total sugars you logged.', 'Keeping added sugars modest helps steady energy and metabolic health.'],
  water: ['Water you logged.', 'Needs vary with size, heat and training; 2–3 L a day is a common ballpark.'],
  caffeine: ['Caffeine you logged.', 'Up to 400 mg/day is generally considered safe for most adults; late-day caffeine can disrupt sleep.'],
  vitamin_a: ['Vitamin A you logged.', 'Supports vision, immune function and skin health. Daily reference: 900 µg.'],
  vitamin_c: ['Vitamin C you logged.', 'Antioxidant supporting immune function and collagen synthesis. Daily reference: 90 mg.'],
  vitamin_d: ['Vitamin D you logged.', 'Supports bone health, immunity and mood. Daily reference: 20 µg.'],
  vitamin_e: ['Vitamin E you logged.', 'Fat-soluble antioxidant protecting cells from oxidative stress. Daily reference: 15 mg.'],
  vitamin_k: ['Vitamin K you logged.', 'Essential for blood clotting and bone metabolism. Daily reference: 120 µg.'],
  vitamin_b6: ['Vitamin B6 you logged.', 'Involved in protein metabolism and neurotransmitter synthesis. Daily reference: 1.7 mg.'],
  vitamin_b12: ['Vitamin B12 you logged.', 'Essential for red blood cell formation and nerve function. Daily reference: 2.4 µg.'],
  folate: ['Folate (Vitamin B9) you logged.', 'Important for DNA synthesis and cell growth. Daily reference: 400 µg.'],
  thiamin: ['Thiamin (Vitamin B1) you logged.', 'Helps convert carbohydrates into energy. Daily reference: 1.2 mg.'],
  riboflavin: ['Riboflavin (Vitamin B2) you logged.', 'Supports cellular energy production and red blood cells. Daily reference: 1.3 mg.'],
  niacin: ['Niacin (Vitamin B3) you logged.', 'Supports metabolism, nervous system and skin health. Daily reference: 16 mg.'],
  pantothenic_acid: ['Pantothenic acid (Vitamin B5) you logged.', 'Essential for synthesizing coenzyme A and energy metabolism. Daily reference: 5 mg.'],
  biotin: ['Biotin (Vitamin B7) you logged.', 'Involved in macronutrient metabolism. Daily reference: 30 µg.'],
  sodium: ['Sodium you logged.', 'Electrolyte important for fluid balance; standard daily upper reference is 2,300 mg.'],
  potassium: ['Potassium you logged.', 'Key electrolyte for blood pressure and muscle function. Daily reference: 4,700 mg.'],
  calcium: ['Calcium you logged.', 'Essential for bone strength and muscle contraction. Daily reference: 1,000 mg.'],
  iron: ['Iron you logged.', 'Carries oxygen in red blood cells and supports energy metabolism. Daily reference: 18 mg.'],
  magnesium: ['Magnesium you logged.', 'Supports muscle recovery, nerve function and sleep quality. Daily reference: 420 mg.'],
  zinc: ['Zinc you logged.', 'Supports immune function, protein synthesis and recovery. Daily reference: 11 mg.'],
  phosphorus: ['Phosphorus you logged.', 'Works with calcium for bone health and energy storage (ATP). Daily reference: 700 mg.'],
  selenium: ['Selenium you logged.', 'Trace mineral supporting thyroid function and antioxidant defense. Daily reference: 55 µg.'],
  copper: ['Copper you logged.', 'Trace mineral involved in iron metabolism and connective tissue. Daily reference: 0.9 mg.'],
  manganese: ['Manganese you logged.', 'Trace mineral supporting bone formation and metabolism. Daily reference: 2.3 mg.'],
  iodine: ['Iodine you logged.', 'Essential for thyroid hormone production. Daily reference: 150 µg.'],
  chromium: ['Chromium you logged.', 'Trace mineral involved in carbohydrate and lipid metabolism. Daily reference: 35 µg.'],
  molybdenum: ['Molybdenum you logged.', 'Trace mineral acting as a cofactor for key enzymes. Daily reference: 45 µg.'],
  chloride: ['Chloride you logged.', 'Electrolyte working alongside sodium for fluid balance. Daily reference: 2,300 mg.'],
  mindful_min: ['Minutes from breathing or meditation sessions (Mindfulness app or others).', 'Even a few minutes a day can help stress and sleep.'],
  stress: ['Garmin’s average stress level for the day, 0–100, estimated from heart rate variability while you’re still.', 'Garmin reads 0–25 as rest, 26–50 low, 51–75 medium and above 75 high stress. It measures strain on the body, so training, illness and alcohol raise it too.'],
  readiness: ['Coach’s own recovery score, 1–100, from HRV, resting heart rate and last night’s sleep, each compared with your previous 30 days. 65 ≈ a normal day for you.', '80+ ready to push, 60–79 good to train, 45–59 take it easier, under 45 prioritise recovery. Not part of Apple Health; Coach calculates it.'],
};
for (const m of METRICS) m.info = INFO[m.key];

export const METRIC_BY_KEY = Object.fromEntries(METRICS.map(m => [m.key, m]));

// HK identifier -> metrics derived from it (heart rate feeds avg + max)
export const METRICS_BY_HK = {};
for (const m of METRICS) if (m.hk) (METRICS_BY_HK[m.hk] ||= []).push(m);

export const METRICS_BY_HAE = {};
for (const m of METRICS) for (const n of m.hae || []) (METRICS_BY_HAE[n] ||= []).push(m);

const FACTORS = {
  // energy -> kcal
  kcal: { kcal: 1, cal: 1, Cal: 1, kJ: 1 / 4.184, kj: 1 / 4.184, J: 1 / 4184 },
  // distance -> km
  km: { km: 1, m: 0.001, mi: 1.609344, ft: 0.0003048, yd: 0.0009144, cm: 0.00001 },
  // mass -> kg / g / mg / µg
  kg: { kg: 1, g: 0.001, lb: 0.45359237, lbs: 0.45359237, st: 6.35029318 },
  g: { g: 1, mg: 0.001, kg: 1000, oz: 28.3495 },
  mg: { mg: 1, g: 1000, mcg: 0.001, ug: 0.001, µg: 0.001, μg: 0.001 },
  µg: { µg: 1, μg: 1, mcg: 1, ug: 1, mg: 1000, g: 1e6 },
  // length -> cm
  cm: { cm: 1, m: 100, mm: 0.1, in: 2.54, ft: 30.48 },
  // volume -> L
  L: { L: 1, l: 1, mL: 0.001, ml: 0.001, fl_oz_us: 0.0295735, 'fl oz': 0.0295735, cup_us: 0.236588 },
  // time -> minutes / hours
  min: { min: 1, s: 1 / 60, sec: 1 / 60, hr: 60, h: 60 },
  h: { h: 1, hr: 1, min: 1 / 60, s: 1 / 3600 },
};

// Convert a raw value in `fromUnit` to the metric's canonical unit.
export function toCanonical(metric, value, fromUnit) {
  if (!Number.isFinite(value)) return null;
  if (metric.unit === '%') return value <= 1 ? value * 100 : value; // Apple stores fractions with unit "%"
  const table = FACTORS[metric.unit];
  if (!table || !fromUnit) return value;
  const f = table[fromUnit] ?? table[fromUnit.trim()];
  return f == null ? value : value * f;
}

export function normalizeWorkoutType(raw) {
  if (!raw) return 'Workout';
  return raw
    .replace(/^HKWorkoutActivityType/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
}
