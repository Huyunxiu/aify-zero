# Transparency

In Web and Electron, **Transparency** is a switch in Appearance. It is off by
default. It works with every **Theme** and keeps the current **Mode Preference**.
Show the **Transparency Level** slider and **Background Image** controls only
when the switch is on.

The sidebar, main pane, Composer, menus, and dialogs show the background.
Start at 60%. As the reader moves the slider to the right, show more of the
background immediately. Keep the sidebar more transparent than the reading area.
Give menus and dialogs enough contrast. Keep text and icons sharp at every level.
Respect the system preference for reduced transparency.

The reader can select, replace, or remove a local **Background Image**. The
selected image takes priority in both apps. With no image, or after removal,
Electron on macOS shows the native window material. Web and other hosts without
native support use soft colors from the current **Theme**. Neither app includes
a built-in image. Use the image from the project owner only for verification.

Show the **Background Blur** slider only when a local image is in use. Start at
0 px. Let the reader adjust the blur from 0 to 32 px in steps of 1 px. Apply it
only to the image. Keep the layout and **Transparency Level** unchanged. Menus,
dialogs, and other floating surfaces blur the content behind them even at 0 px.

Save the switch, level, blur, and image locally across restarts. Do not upload the image
or sync it between devices. When the reader turns **Transparency** off, restore
the usual appearance of the current **Theme**. Keep the level, blur, and image for the
next time the reader turns it on.

Keep the **Background Image** separate from the frosted glass effect so a future
custom **Theme** can supply its own image without changes to each **Surface**.
Custom themes are outside the scope of this release.
