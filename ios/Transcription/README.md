# 设备内音频转谱

`nmp.mlpackage` 是 Spotify [Basic Pitch 的 Core ML 模型](https://github.com/spotify/basic-pitch/tree/fa5997af0a8210982619003269994a1be25eddf3/basic_pitch/saved_models/icassp_2022/nmp.mlpackage)，按随附的 [Apache 2.0 许可](BasicPitch-Apache-2.0.txt)使用。原始模型未修改。源代码版本为 `fa5997af0a8210982619003269994a1be25eddf3`。Xcode 在构建默认原生目标时将模型编译到应用包，运行时无需下载模型或提交录音。

| 文件 | SHA-256 |
| --- | --- |
| Manifest.json | c1fa5ef8acc34703edcd4e90e9a8640bd4673d9f3a68753c3b9d1ca0365e2928 |
| Data/com.apple.CoreML/model.mlmodel | af7bf7d49bc167e0bf0c30aa2ca6b432c3e10df048d2dd4173ff3a738c020858 |
| Data/com.apple.CoreML/weights/weight.bin | 691a6b63c7ddcdde0ee131ff3986dcb1250df47cd738612efde966ba9b4c99cd |

`PracticeChord.m4a` 是项目自制的 5 秒听辨练习，包含一个分解与齐奏的基础和弦、四次同音重复。它也用于模拟器的真实转谱测试。应用不会预存示例的识别结果。
