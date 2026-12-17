const WEB =
  'To go to an address, type it into the field "Address and search bar" and press enter. On a page, click links and type into its fields. TEXT ON SCREEN is the text of the page. To write an email with Gmail, go to the address mail.google.com/mail/?view=cm, then fill in "To recipients", "Subject" and "Message Body" in that order, then click Send.';

/** Short facts about how an app is best driven, given to the model while that app is granted. Not permissions. */
export const APP_NOTES: Readonly<Record<string, string>> = {
  Calculator:
    'For sums, never click its buttons: type the whole sum in one type action and always end it with = , for example "34*5=" (use + - * /; 20% of 50 is "50*0.2="). When TEXT ON SCREEN shows "Expression is" your sum, the answer is in "Display is": answer done with it. Type the next sum from scratch. To change mode, click "Open Navigation", then the mode.',
  Notepad:
    'It is ready for typing as soon as it is open. Type the whole text in one type action. To add at the end, first press ctrl+end; if the last line is not empty, start your text with a new line. To save, press ctrl+s once: it worked even though nothing on the screen changes. To change a word, use the menu Edit, then Replace. To replace or delete everything, press ctrl+a first.',
  Paint: 'Draw with drag on the white canvas.',
  Excel: 'Type a value, then press enter to go down or tab to go right. Formulas start with =.',
  'Google Chrome': WEB,
  'Microsoft Edge': WEB,
};
