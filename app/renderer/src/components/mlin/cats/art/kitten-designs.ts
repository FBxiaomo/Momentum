// Head coordinates are relative to the centre of the face. Each ear pivots
// behind the cheek on its own hinge, so the silhouette can change mid-gesture.
import type { CatId } from "../cat-state";

export interface KittenDesign {
  ink: string;
  fur: string;
  mitten: string;
  cheek: string;
  headY: number;
  eyeGap: number;
  hip: number;
  ears: [string, string];
  face: string;
  tail: string;
  collar: string;
}

const puffEar = `
  <path d="M-43 -8C-48 -20 -45 -42 -39 -44Q-32 -47 -14 -24L-20 -9Z"/>
  <path d="M-39 -21Q-41 -33 -37 -36Q-34 -36 -25 -24Z" fill="#ffb9ad" stroke="none"/>`;
const inkEar = `
  <path d="M-42 -7C-44 -19 -39 -49 -34 -49C-30 -50 -18 -36 -10 -22L-20 -9Z"/>
  <path d="M-36 -19Q-36 -32 -33 -39L-20 -25Z" fill="#d28f91" stroke="none"/>`;
const cloudEar = `
  <path fill="#9a97c8" d="M-43 -8Q-53 -33 -46 -45Q-42 -49 -15 -27L-18 -13Z"/>
  <path d="M-40 -19Q-45 -31 -42 -37Q-36 -35 -27 -25Z" fill="#f8bfc1" stroke="none"/>`;
const mirror = (ear: string) => `<g transform="scale(-1 1)">${ear}</g>`;

export const KITTENS: Record<CatId, KittenDesign> = {
  puff: {
    ink: "#493329", fur: "#fffdf6", mitten: "#fffdf6", cheek: "#ffa798",
    headY: 61, eyeGap: 16, hip: 35,
    ears: [puffEar, mirror(puffEar)],
    face: `
      <path stroke="none" d="M-43 -14Q-34 -27 -16 -29Q0 -33 16 -29Q34 -26 43 -14L48 -4Q58 0 51 8Q60 22 32 28Q0 38 -32 28Q-60 20 -51 8Q-58 0 -48 -4Z"/>
      <path fill="#f3dcbb" stroke="none" d="M16 -29Q35 -27 43 -14L46 -6Q25 -2 20 -11Q13 -17 16 -29Z"/>
      <path fill="none" d="M-16 -29Q-11 -31 -5 -31C-10 -39 1 -41 6 -33Q13 -37 16 -29M-43 -14Q-48 -10 -48 -5Q-59 -2 -51 7Q-61 15 -44 20L-47 23C-39 33 -16 33 0 33Q34 34 46 23L43 20Q61 16 51 7Q59 -2 48 -5L43 -14"/>
      <path stroke="#e5cfae" stroke-width="2.7" fill="none" d="M-5 -25Q1 -21 5 -26"/>
      <g transform="translate(-37 -21) rotate(-21)" stroke-width="3.3" fill="#7fd1b3">
        <path d="M-2 0Q-11 -11 -15 -6Q-19 0 -15 8Q-12 12 -2 5M2 0Q12 -11 15 -6Q18 1 14 8Q12 11 2 5"/>
        <path fill="#acf1d4" d="M-5 1C-5 -5 5 -5 5 1S-5 8 -5 1Z"/>
      </g>`,
    tail: `
      <path fill="#fbebd6" d="M105 105Q121 107 126 94C131 79 135 74 144 76Q147 66 155 74Q168 76 162 91L165 90Q166 102 157 110Q145 128 111 124Z"/>
      <path stroke="none" fill="#fffdf6" d="M132 86Q136 76 146 79Q149 70 154 77Q166 78 159 92L163 92Q161 101 155 105Q148 99 148 95L143 97Q139 91 140 87Z"/>`,
    collar: `
      <path fill="#90d4bb" stroke-width="3" d="M-22 -4Q0 4 22 -4L18 3Q0 9 -18 3Z"/>
      <circle cy="6" r="5.8" fill="#ffd16d" stroke-width="2.8"/>
      <path d="M-1 8H1" stroke-width="2.3"/>`,
  },
  ember: {
    ink: "#502c1e", fur: "#ffb552", mitten: "#fff5df", cheek: "#ff8670",
    headY: 65, eyeGap: 17, hip: 40,
    ears: [`
      <path d="M-46 -9Q-51 -24 -43 -40Q-39 -45 -15 -25L-14 -10Z"/>
      <path fill="#fb8975" stroke="none" d="M-41 -19Q-44 -26 -40 -34L-27 -24Z"/>`, `
      <path d="M15 -25C30 -40 42 -50 45 -35Q50 -22 45 -8L22 -9Z"/>
      <path fill="#fb8975" stroke="none" d="M27 -24Q39 -37 40 -33L41 -19Z"/>`],
    face: `
      <path stroke="none" d="M-45 -14Q-31 -25 -16 -27Q0 -30 16 -27Q34 -24 45 -14C62 12 53 33 0 32Q-66 34 -45 -14Z"/>
      <path fill="#fff4dc" stroke="none" d="M-49 7Q-26 11 -11 6Q1 -1 12 6Q29 12 51 6Q49 34 0 32Q-45 34 -49 8Z"/>
      <path fill="#e7792e" stroke="none" d="M-17 -26Q-12 -11 -8 -15L-9 -28L-3 -28Q0 -5 5 -13L7 -28L13 -27Q11 -9 17 -16L21 -25Q4 -31 -17 -26ZM-47 -10Q-28 -7 -34 -3L-51 -4L-51 0Q-28 3 -35 7L-51 8ZM46 -11Q30 -6 34 -3L51 -5L52 -1Q29 3 36 7L51 7Z"/>
      <path fill="none" d="M-16 -27Q0 -30 16 -27M-45 -14C-63 8 -53 33 0 32C46 33 66 14 45 -14"/>
      <path d="M-41 -37Q-30 -42 -22 -33L-32 -23Q-42 -28 -41 -37Z" fill="#ffcd75" stroke-width="3.6"/>`,
    tail: `
      <path d="M107 107C140 108 133 88 132 79C130 56 157 57 157 82C160 108 142 128 110 127Z"/>
      <path fill="#e2782d" stroke="none" d="M134 94L155 99L151 108L130 102ZM123 107L137 120L127 124L115 109Z"/>
      <path fill="#fff0ce" stroke="none" d="M134 80Q134 63 144 66Q153 67 155 81Q145 85 134 80Z"/>`,
    collar: `
      <path fill="#e76743" stroke-width="3.2" d="M-23 -5Q-1 -1 23 -6Q17 4 4 14Q0 17 -4 14Q-18 4 -23 -5Z"/>
      <path d="M-8 4L0 10L8 4" stroke-width="2.2" stroke="#ffca88" fill="none"/>`,
  },
  ink: {
    ink: "#302733", fur: "#817b8c", mitten: "#f5ecdd", cheek: "#f49788",
    headY: 62, eyeGap: 15.5, hip: 30,
    ears: [inkEar, mirror(inkEar)],
    face: `
      <path stroke="none" d="M-42 -13L-13 -28Q0 -30 13 -28L42 -13Q54 11 34 24Q0 38 -34 24Q-53 14 -42 -13Z"/>
      <path fill="#9892a2" stroke="none" d="M-41 -13L-13 -28Q0 -30 13 -28L39 -15Q19 -23 4 -18L0 -13L-7 -18Q-28 -20 -41 -10Z"/>
      <path fill="none" d="M-13 -28Q-1 -30 13 -28M-42 -13Q-48 -5 -45 5L-50 7Q-46 18 -34 21L-36 24C-21 31 19 33 36 23L33 21Q47 16 49 6L45 5Q47 -5 42 -13"/>
      <path fill="#ffde89" stroke="none" d="M-2 -22Q-5 -13 6 -16C2 -7 -11 -14 -2 -22Z"/>`,
    tail: `
      <path stroke-width="17" fill="none" d="M104 119C139 130 155 108 147 85C137 60 147 44 158 53"/>
      <path stroke="#817b8c" stroke-width="9.4" fill="none" d="M104 119C139 130 155 108 147 85C137 60 147 44 158 53"/>
      <path stroke="#fff0da" stroke-width="9.5" fill="none" d="M145 59Q148 46 158 53"/>`,
    collar: `
      <path d="M-20 -4Q0 6 20 -4" stroke="#e68c63" stroke-width="5" fill="none"/>
      <path d="M0 -2C-4 6 3 10 9 4C9 15 -7 17 -9 7Q-11 0 0 -2Z" fill="#ffda71" stroke-width="2.9"/>`,
  },
  miso: {
    ink: "#47302a", fur: "#fffaf0", mitten: "#fffaf0", cheek: "#ff9c86",
    headY: 64, eyeGap: 14.5, hip: 41,
    ears: [`
      <path fill="#5d5056" d="M-46 -7Q-58 -26 -47 -37Q-40 -44 -13 -24L-17 -7Z"/>
      <path fill="#eda290" stroke="none" d="M-43 -15L-45 -31L-29 -24Z"/>`, `
      <path fill="#f69b4d" d="M14 -25Q38 -49 44 -39Q50 -31 44 -6L23 -8Z"/>
      <path fill="#ffbe99" stroke="none" d="M27 -23L40 -34L40 -18Z"/>`],
    face: `
      <path stroke="none" d="M-46 -13Q-28 -29 -16 -29Q2 -33 17 -28Q35 -25 44 -13C65 18 41 31 0 31C-42 31 -64 17 -46 -13Z"/>
      <path fill="#5d5056" stroke="none" d="M-47 -14L-24 -32L-17 -29L-7 -30Q-5 -18 -15 -12C-27 -7 -25 5 -36 5Q-46 7 -51 1Z"/>
      <path fill="#f69b4d" stroke="none" d="M7 -30Q13 -17 19 -14C26 -10 24 0 34 2Q40 5 50 -1L44 -16L26 -30Z"/>
      <path fill="none" d="M-17 -29Q-1 -33 17 -28M-46 -13C-65 14 -44 32 0 31C43 32 65 16 44 -13"/>
      <path fill="#716066" d="M-51 -23C-57 -38 -39 -42 -27 -31L-40 -19Q-47 -16 -51 -23Z" stroke-width="3.7"/>
      <ellipse cx="8" cy="-16" rx="4.6" ry="3.6" fill="#f69b4d" stroke="none"/>`,
    tail: `
      <path fill="#5d5056" d="M110 102Q124 99 129 91Q139 75 151 86Q164 92 155 107C147 120 126 122 111 118Z"/>
      <path stroke="none" fill="#ffb269" d="M118 104Q129 98 131 91Q132 107 146 112L134 116Q122 112 118 104Z"/>`,
    collar: `
      <path fill="none" d="M-19 -1Q-7 5 10 10L20 -1" stroke-width="5"/>
      <path d="M-19 -1Q-7 5 10 10L20 -1" stroke="#87a754" stroke-width="2" fill="none"/>
      <g transform="translate(5 10) rotate(6)" stroke-width="3">
        <path fill="#b4d57b" d="M-13 -7Q0 -10 13 -7L12 5Q12 12 -10 9Q-14 8 -13 -7Z"/>
        <path fill="#cee899" d="M-13 -7Q0 -9 13 -7Q10 2 1 2Q-10 2 -13 -7Z"/>
        <circle cy="2" r="2.6" fill="#ffce71" stroke-width="2"/>
      </g>`,
  },
  cloud: {
    ink: "#39304d", fur: "#eeedfc", mitten: "#fffbfb", cheek: "#ff9eac",
    headY: 65, eyeGap: 16.5, hip: 38,
    ears: [cloudEar, mirror(cloudEar)],
    face: `
      <path stroke="none" d="M-46 -14L-17 -30Q-3 -34 17 -30L45 -14Q56 2 49 14Q40 33 0 34Q-40 34 -51 13Q-57 -1 -46 -14Z"/>
      <path fill="#aaa6d6" stroke="none" d="M-46 -14L-27 -31Q-21 -31 -10 -31Q-2 -25 -4 -11Q-8 10 -30 10Q-43 6 -49 -2ZM46 -14L27 -31Q21 -31 10 -31Q2 -25 4 -11Q8 10 30 10Q43 6 49 -2Z"/>
      <path fill="#fffbfe" stroke="none" d="M-47 9Q-31 21 -14 7Q0 -7 14 7Q31 21 47 9Q42 33 0 33Q-42 33 -47 9Z"/>
      <path fill="none" d="M-17 -30Q-11 -33 -6 -32L-11 -38Q-2 -38 3 -33Q10 -37 17 -30M-46 -14L-53 -5L-49 -4Q-58 1 -55 9L-50 8Q-56 19 -42 20L-46 24Q-37 30 -25 30Q-17 35 -6 32Q3 38 12 32Q33 35 46 24L42 20Q56 19 50 8L55 9Q58 1 49 -4L53 -5L46 -14"/>
      <path stroke-width="2.7" d="M-10 -27Q-4 -19 3 -24" fill="none" stroke="#b0abd5"/>`,
    tail: `
      <path fill="#aaa6d6" d="M104 102C135 107 122 86 134 70L135 77C140 72 135 57 152 51Q151 59 158 61Q166 67 161 79L166 75C172 100 154 126 123 126L107 122Z"/>
      <path fill="#f4f0ff" stroke="none" d="M135 86Q140 82 141 73Q141 62 149 56Q150 60 158 65Q163 72 156 84L164 80Q165 88 160 96L158 90Q153 96 146 96L147 91Q137 92 135 86Z"/>
      <path fill="none" stroke="#d9d3f4" stroke-width="5" d="M129 105Q139 113 151 108"/>`,
    collar: `
      <g transform="translate(0 8) rotate(-9)" stroke-width="3">
        <rect x="-14" y="-9" width="28" height="18" rx="3" fill="#cfb1f4"/>
        <path d="M-13 -7L0 2L13 -7" fill="#f6eaff" stroke-width="2.4"/>
        <path d="M0 6C-9 -1 -2 -5 0 -2C4 -6 8 0 0 6" fill="#ff8b9b" stroke-width="1.6"/>
      </g>`,
  },
};
