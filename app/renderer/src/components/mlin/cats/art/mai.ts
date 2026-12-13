export const MAI_OUTLINE = "M19 174 54 76Q62 51 88 51H101Q116 51 122 65L133 90Q135 95 139 91L166 62Q176 51 191 51H208C227 51 237 63 233 82L216 172Q210 205 175 205H43C23 205 13 193 19 174Z";
const sides = ["#3228A8", "#362DB7", "#3D35C9", "#433EDB", "#4946E6"];

export const MAI_ART = `
<g data-mai="body" stroke-linecap="round" stroke-linejoin="round">
  ${sides.map((fill, index) => `<path data-mai="side${index}" fill="${fill}" d="${MAI_OUTLINE}"/>`).join("")}
  <path fill="#514FF0" d="${MAI_OUTLINE}"/>
  <g data-mai="face" fill="#fff">
    <g data-mai="blush" fill="#FFACCA" opacity="0">
      <ellipse cx="84" cy="153" rx="13" ry="6"/><ellipse cx="184" cy="153" rx="13" ry="6"/>
    </g>
    ${[104,164].map((x,index) => `<g transform="translate(${x} 132)">
      <g data-mai="eye${index}">
        <circle data-mai="dot${index}" r="11.5"/>
        <path data-mai="arc${index}" fill="none" stroke="white" stroke-width="8" opacity="0"/>
        <path data-mai="star${index}" fill="#FFF4AB" opacity="0" d="M0 -17 Q3 -3 16 0 Q3 3 0 17 Q-3 3 -16 0 Q-3 -3 0 -17Z"/>
        <path data-mai="heart${index}" fill="#FFB3D2" opacity="0" d="M0 14 C-29 -5 -9 -22 0 -10 C9 -22 29 -5 0 14Z"/>
      </g>
      <path data-mai="brow${index}" fill="none" stroke="#fff" stroke-width="5.5" opacity="0"/>
    </g>`).join("")}
    <path data-mai="mouth" d="M123 148Q134 160 145 148" fill="none" stroke="#fff" stroke-width="7.5"/>
  </g>
</g>
<g stroke-linecap="round" stroke-linejoin="round">
  <path data-mai="spark" opacity="0" fill="#FFD75C" stroke="#E9A637" stroke-width="2" d="M0 -16 Q2 -3 14 0 Q2 3 0 16 Q-2 3 -14 0 Q-2 -3 0 -16Z"/>
  <path data-mai="tiny" opacity="0" fill="#9186FF" d="M0 -11 Q2 -2 10 0 Q2 2 0 11 Q-2 2 -10 0 Q-2 -2 0 -11Z"/>
  <path data-mai="love" opacity="0" fill="#FF739F" d="M0 12 C-29 -5 -9 -22 0 -10 C9 -22 29 -5 0 12Z"/>
  <path data-mai="alert" opacity="0" stroke="#FF9955" stroke-width="7" d="M0 -10V3 M0 13V14"/>
  <path data-mai="wave" opacity="0" fill="none" stroke="#9489FF" stroke-width="5" d="M-8 -10Q2 0 -8 10 M2 -16Q18 0 2 16"/>
  <path data-mai="sleep" opacity="0" fill="none" stroke="#9287F7" stroke-width="4.5" d="M-12 0H-1L-12 12H-1 M5 -16H18L5 -3H18"/>
</g>`;
