# Timesheet Helper

A Tampermonkey userscript for the Burns & McDonnell Unanet timesheet. It keeps favorites and usage history in Tampermonkey storage in your Chrome profile.

## Install

1. In Chrome with Tampermonkey enabled, open the [Raw userscript for the `main` branch](https://raw.githubusercontent.com/atroedel-BMcD/timesheet-helper/refs/heads/main/Timesheet%20Helper.user.js).
2. Choose **Install** or **Update** when Tampermonkey opens the script. Use the same link to update an existing installation in place if an update check misses a release.
3. In the same Chrome profile, open Unanet and choose **Timesheet Helper** in the lower-right corner or **Open Timesheet Helper** in the Tampermonkey menu. From other Unanet pages, choose **Open current timesheet** and enter **Edit** mode. Use the launcher on read-only timesheets to import history.

The installed script checks the Raw `main` branch URL for newer versions. If you imported history in v0.1.0, open one of your read-only timesheets after updating to bring that history into the edit panel. If the launcher is missing, check that the script is enabled and that Chrome allows Tampermonkey to run userscripts. [Tampermonkey setup help](https://www.tampermonkey.net/faq.php?locale=en&q=Q209)

## Use the helper

- **Previous Week.** When you edit your timesheet, the read-only reference shows the previous period’s projects, tasks, dated columns, and totals. The helper first looks up the exact prior period in Unanet. It automatically caches your hours in this Chrome profile during editing and when leaving the form, including when you save or submit. It also caches verified hours whenever you open your read-only timesheet. If the live lookup fails, the reference uses its verified copy first and marks hours taken from the edit form as potentially unsaved. If this browser has no copy, use **Open timesheet list** and open the prior period’s read-only timesheet to load it. **Timesheet Helper → Import charges** also saves the copy and adds the charges to Recent and Most Used.
- **Current tasks.** The helper opens to the project/task rows already on the timesheet. Select the rows to fill and choose **Split selected tasks**. Duplicate charges appear as separate rows with their pay code and location. Use **Refresh rows** after adding or changing a task in Unanet while the panel is open.
- **Search and favorites.** Type part of a project number, project name, task code, or task name. The helper searches current rows, favorites, and history as you type. Click **Search Unanet** to find chargeable tasks from the timesheet’s project catalog, including projects and tasks that have no row yet. Click the star to add or remove a favorite.
- **History.** Open any completed timesheet and click **Import charges** in the helper. Repeat for each period you want to include. **Recent** sorts charges by date. **Most Used** counts distinct timesheets, so reimporting a period does not increase the count. A successful **Apply to form** is also recorded as use, including when you later discard the unsaved form.
- **Daily split.** Select the charges, open **Split**, and enter hours in 15-minute steps. Use `.25`, `.50`, `.75`, or a whole hour for fractions of the total. Blank days are skipped. When a daily total does not divide evenly, the helper rotates the extra quarter-hours among the charges to preserve the day’s total.
- **Preview and apply.** **Preview split** shows the daily and per-charge totals and identifies missing charges. **Apply to form** reuses existing charge rows, inserts blank rows when needed, and selects missing projects and tasks through Unanet’s own pickers before filling hours. The helper stops if a target already has hours, the charge is ambiguous, or Unanet cannot validate a charge. Review labor category, location, pay code, and hours in Unanet, then use its **Save** or **Submit** when ready.

The first Friday is labeled **PM** and the last Friday **AM** for the Friday-to-Friday period.
