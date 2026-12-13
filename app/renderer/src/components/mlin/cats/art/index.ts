import { CAT_IDS, type CatId } from "../cat-state";
import { neutralCatPose } from "../cat-pose";
import { makeKitten } from "./kitten";
export const CAT_ART = Object.fromEntries(CAT_IDS.map((id, index) => [id,
    '<g stroke-linecap="round" stroke-linejoin="round">' + makeKitten(index)(neutralCatPose()) + "</g>",
])) as Record<CatId, string>;
