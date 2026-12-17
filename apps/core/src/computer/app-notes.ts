/** Short facts about how an app is best driven, given to the model while that app is granted. Not permissions. */
export const APP_NOTES: Readonly<Record<string, string>> = {
  Calculator:
    'Never click its buttons. Type the whole sum in one type action and always end it with = , for example "34*5=" (use + - * /; 20% of 50 is "50*0.2="). When TEXT ON SCREEN shows "Expression is" your sum, the answer is in "Display is": answer done with it.',
  Notepad: 'It is ready for typing as soon as it is open. Type the whole text in one type action.',
  Paint: 'Draw with drag on the white canvas.',
  Excel: 'Type a value, then press enter to go down or tab to go right. Formulas start with =.',
  'Google Chrome': 'Press ctrl+l, then type an address or a search, then press enter.',
  'Microsoft Edge': 'Press ctrl+l, then type an address or a search, then press enter.',
};
