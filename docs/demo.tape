# Records the demo GIF for the README.
# Run from the repo root:  vhs docs/demo.tape
# It makes ONE real call to the BFL API (about 5 credits) using the key in .env.
# The key itself is never printed.

Output docs/demo.gif

Require node

Set Shell "bash"
Set FontSize 20
Set Width 1200
Set Height 760
Set Padding 30
Set TypingSpeed 40ms
Set Theme "Catppuccin Mocha"

# Show the code: this is all a user has to write.
Type "cat examples/demo.mjs"
Sleep 300ms
Enter
Sleep 4s

# Run it and wait until the cost line is printed (max 60 s).
# The regex needs a number after "Cost:" so it does not match the code shown above.
Type "node --env-file=.env examples/demo.mjs"
Sleep 300ms
Enter
Wait+Screen@60s /Cost: +[0-9]/
Sleep 4s
