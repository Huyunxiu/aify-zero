# 界面主题只改值，不改名

样式表从前把每个颜色都写成手写声明。每个 token 是对 `--background` 和 `--foreground`
做一次 `color-mix()`，所以 token 会跟着页面在浏览器里重算，而第二套主题就是第二段手写
的块。

现在颜色来自一个生成器。`packages/ui/src/theme` 把调色板算成 token，
`scripts/generate-theme.ts` 把它们写进 `theme.generated.css`，样式表 import 这个文件。
名字一个没动：`--background`、`--border`、`--ring`、三十档 `--neutral-*`、七个
`--shadow-*`，以及它们背后那组 `--elevation-*`，都还是 shadcn 组件会去要的那几个。

改动的规矩是：值可以动，名字可以加，不许删、不许改名。
`packages/ui/tests/theme-contract.test.ts` 持有这份清单。

## 考虑过的选项

- **保留手写 token，只调一次值**：改动最小，也不用维护生成器。它答不了第二套调色板，
  而这正是问题被提出的原因。
- **把 token 改成生成器自己的词汇**：样式表更短，也没有翻译层。每个装进来的 shadcn
  组件读的都是公开的那组名字，所以读者下一次装的组件会完全没颜色——表现成一块空白，
  而不是一个报错。
- **把值生成进公开的名字里**（选了这个）：值只有一个权威，契约保住。代价是放弃浏览器端
  的 `color-mix()`：token 不再自己跟着 `--background` 走，所以一套主题是一整块，不是一个数。

## 后果

加一套调色板意味着跑生成器，而不是改样式表。现在在 `globals.css` 里手改颜色不会生效，
因为生成的文件在后面声明了同一个名字。让这两条同时成立的是契约测试：一个名字消失时它
会红，`globals.css` 又开始声明颜色时它也会红。
