// "No" in Windows' permission box, told from any other failure in any Windows language (27 Dec 2026). Windows words
// the error in the PC's own language ("The operation was canceled by the user", "Der Vorgang wurde durch den Benutzer
// abgebrochen"), so the text is compared, on that PC, with Windows' own text for that error (1223, ERROR_CANCELLED)
// and marked. PS_ERROR is the last line of a PowerShell catch block; declined(msg) and plain(msg) read what it printed.
const PS_ERROR = '"error|$(if ($_.Exception.Message.Contains((New-Object ComponentModel.Win32Exception 1223).Message.TrimEnd(\'.\'))) { \'[declined] \' })$($_.Exception.Message)"';
const declined = (msg) => /\[declined\]|cancel/i.test(String(msg || ''));
const plain = (msg) => String(msg || '').replace('[declined] ', '');
module.exports = { PS_ERROR, declined, plain };
